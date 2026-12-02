import { Injectable, NotFoundException, BadRequestException, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model } from 'mongoose';
import { Product, ProductDocument } from './product.schema';
import { CreateProductDto } from './dto/create-product.dto';
import { CategoriesService } from '../categories/categories.service';
import { SubcategoriesService } from '../subcategories/subcategories.service';
import { Types } from 'mongoose';

@Injectable()
export class ProductsService implements OnModuleInit {
  constructor(
    @InjectModel(Product.name) private productModel: Model<ProductDocument>,
    private readonly categoriesService: CategoriesService,
    private readonly subcategoriesService: SubcategoriesService,
  ) { }

  async onModuleInit() {
    try {
      // Self-healing migration for existing products without the images array
      const legacyProducts = await this.productModel.find({
        $or: [
          { images: { $exists: false } },
          { images: { $size: 0 } }
        ],
        image: { $exists: true, $ne: '' }
      }).exec();

      if (legacyProducts.length > 0) {
        console.log(`🧹 Found ${legacyProducts.length} legacy products without images array. Migrating...`);
        for (const prod of legacyProducts) {
          prod.images = [prod.image];
          await prod.save();
        }
        console.log('✅ Migrated legacy products successfully.');
      }
    } catch (err) {
      console.error('❌ Failed to migrate products database:', err);
    }
  }

  async findAll(
    category?: string,
    subcategory?: string,
    search?: string,
    inStockOnly?: boolean,
    store?: string,
    showOnApp?: boolean,
  ): Promise<Product[]> {
    const filter: any = {};
    if (store) {
      filter.store = new Types.ObjectId(store);
    }

    if (showOnApp) {
      // Hide out-of-stock products from the customer app
      filter.inStock = { $ne: false };

      // Find all categories that are hidden (showOnApp === false)
      const hiddenCategories = await this.categoriesService.findAll(false, false, store);
      const hiddenNames = hiddenCategories
        .map(c => c.name?.trim())
        .filter(Boolean);

      if (hiddenNames.length > 0) {
        const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const hiddenRegexes = hiddenNames.map(n => new RegExp(`^${escapeRegex(n)}$`, 'i'));

        // If a specific category was requested that is hidden, return empty immediately
        if (category && category !== 'All') {
          const isCategoryHidden = hiddenRegexes.some(r => r.test(category.trim()));
          if (isCategoryHidden) {
            return [];
          }
        }

        filter.category = { $nin: hiddenRegexes };
      }
    }

    if (category && category !== 'All') {
      filter.category = new RegExp(`^${category.trim()}$`, 'i');
    }
    if (subcategory && subcategory !== 'All') {
      // if subcategory looks like an ObjectId, match directly
      if (/^[0-9a-fA-F]{24}$/.test(subcategory)) {
        filter.subcategory = subcategory;
      } else {
        // try to resolve name -> id using subcategories service within provided category
        const list = await this.subcategoriesService.findByCategory(category || '');
        const found = list.find(s => (s.name || '').toLowerCase() === subcategory.trim().toLowerCase());
        if (found) {
          filter.subcategory = String(found._id);
        } else {
          // unresolved subcategory name -> no results
          return [];
        }
      }
    }
    if (search) {
      filter.$or = [
        { 'name.en': new RegExp(search, 'i') },
        { 'name.mr': new RegExp(search, 'i') },
        { brand: new RegExp(search, 'i') },
      ];
    }
    if (inStockOnly) {
      filter.inStock = true;
    }
    return this.productModel.find(filter).sort({ createdAt: -1 }).lean().exec() as any;
  }

  async findOne(id: string): Promise<Product> {
    const product = await this.productModel.findById(id).exec();
    if (!product) throw new NotFoundException('Product not found');
    return product;
  }

  async create(dto: CreateProductDto): Promise<Product> {
    dto = this.normalizeProductInput(dto);
    if (dto.category) {
      try {
        const cat = await this.categoriesService.ensureCategoryExists(dto.category, dto.store);
        if (cat) {
          dto.category = cat.name;
        }
      } catch (catErr) {
        console.warn('ensureCategoryExists warning:', catErr);
      }
    }

    // Resolve subcategory id if provided as name
    if (dto.subcategory && typeof dto.subcategory === 'string') {
      try {
        const subVal = String(dto.subcategory).trim();
        if (Types.ObjectId.isValid(subVal)) {
          dto.subcategory = subVal as any;
        } else {
          const found = await this.subcategoriesService.findByCategory(dto.category || '')
            .then(list => list.find(s => (s.name || '').toLowerCase() === subVal.toLowerCase()));
          if (found && found._id) {
            dto.subcategory = String(found._id) as any;
          } else {
            delete dto.subcategory;
          }
        }
      } catch {
        delete dto.subcategory;
      }
    }

    // Duplicate submission guard (e.g. rapid double-clicks from admin UI within 10 seconds)
    const enName = dto.name?.en ? String(dto.name.en).trim() : '';
    if (enName) {
      try {
        const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        const storeFilter = (dto.store && Types.ObjectId.isValid(String(dto.store)))
          ? { store: new Types.ObjectId(String(dto.store)) }
          : {};
        const recentDuplicate = await this.productModel.findOne({
          ...storeFilter,
          'name.en': new RegExp(`^${escapeRegex(enName)}$`, 'i'),
          price: dto.price,
          createdAt: { $gte: new Date(Date.now() - 10000) }
        }).exec();

        if (recentDuplicate) {
          console.warn(`⚠️ Duplicate product creation prevented within 10s window: "${enName}"`);
          return recentDuplicate;
        }
      } catch (dupErr) {
        console.warn('Duplicate check warning:', dupErr);
      }
    }

    if (!dto.name?.en || !String(dto.name.en).trim()) {
      throw new BadRequestException('Product name is required');
    }
    if (dto.price == null || isNaN(Number(dto.price))) {
      throw new BadRequestException('Valid product price is required');
    }

    try {
      const created = new this.productModel(dto);
      return await created.save();
    } catch (err: any) {
      console.error('❌ Failed to save product:', err);
      if (err?.name === 'ValidationError' || err?.name === 'CastError') {
        throw new BadRequestException(err.message);
      }
      throw err;
    }
  }

  async update(id: string, dto: Partial<CreateProductDto>): Promise<Product> {
    dto = this.normalizeProductInput(dto, true);
    if (dto.category) {
      try {
        const cat = await this.categoriesService.ensureCategoryExists(dto.category, dto.store);
        if (cat) {
          dto.category = cat.name;
        }
      } catch (catErr) {
        console.warn('ensureCategoryExists warning in update:', catErr);
      }
    }
    if (dto.subcategory && typeof dto.subcategory === 'string') {
      try {
        const subVal = String(dto.subcategory).trim();
        if (Types.ObjectId.isValid(subVal)) {
          dto.subcategory = subVal as any;
        } else {
          const found = await this.subcategoriesService.findByCategory(dto.category || '')
            .then(list => list.find(s => (s.name || '').toLowerCase() === subVal.toLowerCase()));
          if (found && found._id) {
            dto.subcategory = String(found._id) as any;
          } else {
            delete dto.subcategory;
          }
        }
      } catch {
        delete dto.subcategory;
      }
    }
    try {
      const updated = await this.productModel
        .findByIdAndUpdate(id, dto, { new: true, returnDocument: 'after' })
        .exec();
      if (!updated) throw new NotFoundException('Product not found');
      return updated;
    } catch (err: any) {
      console.error('❌ Failed to update product:', err);
      if (err?.name === 'ValidationError' || err?.name === 'CastError') {
        throw new BadRequestException(err.message);
      }
      throw err;
    }
  }

  // Normalize incoming product payloads to match CreateProductDto shape
  private normalizeProductInput(input: any, isUpdate = false): any {
    if (!input || typeof input !== 'object') return input;
    const dto: any = { ...input };

    // Normalize name: accept string, {en,mr} or nameEn/nameMr, and ensure neither en nor mr is empty
    if (typeof dto.name === 'string') {
      const trimmed = dto.name.trim();
      dto.name = { en: trimmed, mr: trimmed };
    } else if (dto.name && typeof dto.name === 'object') {
      const en = String(dto.name.en ?? dto.nameEn ?? '').trim();
      const mr = String(dto.name.mr ?? dto.nameMr ?? '').trim();
      dto.name = {
        en: en || mr,
        mr: mr || en,
      };
      delete dto.nameEn;
      delete dto.nameMr;
    } else if (dto.nameEn || dto.nameMr) {
      const en = String(dto.nameEn ?? '').trim();
      const mr = String(dto.nameMr ?? '').trim();
      dto.name = {
        en: en || mr,
        mr: mr || en,
      };
      delete dto.nameEn;
      delete dto.nameMr;
    }

    // Coerce numeric fields
    if (dto.price != null) dto.price = Number(dto.price) || 0;
    if (dto.mrp != null) dto.mrp = Number(dto.mrp) || dto.price || 0;
    if (dto.discount != null) dto.discount = Number(dto.discount) || 0;

      // Coerce boolean inStock (handle string 'true'/'false') and legacy stock/int fields
      if (typeof dto.inStock === 'string') {
        dto.inStock = dto.inStock.trim().toLowerCase() === 'true';
      } else if (dto.inStock == null && dto.stock != null) {
        dto.inStock = Number(dto.stock) > 0;
      }

          // Normalize image and images array (only on create or if image fields are provided)
          if (!isUpdate || dto.images !== undefined || dto.image !== undefined) {
            if (dto.images && Array.isArray(dto.images)) {
              dto.images = dto.images.filter((img: any) => typeof img === 'string' && img.trim() !== '');
              if (!dto.image && dto.images.length > 0) {
                dto.image = dto.images[0];
              }
            } else if (dto.image && typeof dto.image === 'string') {
              dto.images = [dto.image];
            } else if (Array.isArray(dto.image) && dto.image.length > 0) {
              dto.images = dto.image.filter((img: any) => typeof img === 'string' && img.trim() !== '');
              dto.image = dto.images[0] || '';
            } else if (!isUpdate) {
              dto.images = [];
            }
          }

          // Trim category strings
          if (typeof dto.category === 'string') dto.category = dto.category.trim();

          // Sanitize subcategory
          if (dto.subcategory != null) {
            const subVal = typeof dto.subcategory === 'object' ? (dto.subcategory._id || dto.subcategory.id) : dto.subcategory;
            const strSub = String(subVal || '').trim();
            if (!strSub || strSub === 'null' || strSub === 'undefined' || strSub === 'All') {
              delete dto.subcategory;
            } else {
              dto.subcategory = strSub;
            }
          } else {
            delete dto.subcategory;
          }

          // Sanitize store: ensure valid ObjectId or omit
          if (dto.store != null) {
            const storeVal = typeof dto.store === 'object' ? (dto.store._id || dto.store.id) : dto.store;
            const strStore = String(storeVal || '').trim();
            if (strStore && Types.ObjectId.isValid(strStore)) {
              dto.store = new Types.ObjectId(strStore);
            } else {
              delete dto.store;
            }
          } else {
            delete dto.store;
          }

          return dto;
        }

  async remove(id: string): Promise < void> {
          const res = await this.productModel.findByIdAndDelete(id).exec();
          if(!res) throw new NotFoundException('Product not found');
        }

  async getStats(store ?: string): Promise < { total: number } > {
          const filter: any = store ? { store: new Types.ObjectId(store) } : {};
          const total = await this.productModel.countDocuments(filter).exec();
          return { total };
        }
      }
