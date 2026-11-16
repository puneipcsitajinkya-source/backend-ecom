import { Injectable, NotFoundException, BadRequestException, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Category, CategoryDocument } from './category.schema';
import { Product, ProductDocument } from '../products/product.schema';

@Injectable()
export class CategoriesService implements OnModuleInit {
  constructor(
    @InjectModel(Category.name) private categoryModel: Model<CategoryDocument>,
    @InjectModel(Product.name) private productModel: Model<ProductDocument>,
  ) { }

  async onModuleInit() {
    const count = await this.categoryModel.countDocuments().exec();
    if (count === 0) {
      const defaults = [
        { name: 'Grocery', icon: '🛒' },
        { name: 'Clothing', icon: '👕' },
        { name: 'Vegetables', icon: '🥦' },
        { name: 'Fruits', icon: '🍎' },
        { name: 'Leafy Greens', icon: '🥬' },
        { name: 'Roots & Tubers', icon: '🥔' },
        { name: 'Herbs', icon: '🌿' },
        { name: 'General', icon: '📦' },
      ];
      await this.categoryModel.insertMany(defaults);
      console.log('🌱 Default categories seeded successfully!');
    }
    // Migration: ensure all existing categories have showOnApp field initialized to true
    await this.categoryModel.updateMany({ showOnApp: { $exists: false } }, { $set: { showOnApp: true } }).exec();

    // Migration: ensure all existing categories have mainCategory initialized
    await this.categoryModel.updateMany(
      { $or: [{ mainCategory: { $exists: false } }, { mainCategory: '' }] },
      { $set: { mainCategory: 'Grocery & Kitchen', mainCategoryIcon: '' } }
    ).exec();

    // Migration: ensure all existing categories have the images array initialized
    const legacyCategories = await this.categoryModel.find({
      $or: [
        { images: { $exists: false } },
        { images: { $size: 0 } }
      ],
      image: { $exists: true, $ne: '' }
    }).exec();
    if (legacyCategories.length > 0) {
      console.log(`🧹 Found ${legacyCategories.length} legacy categories without images array. Migrating...`);
      for (const cat of legacyCategories) {
        cat.images = [cat.image];
        await cat.save();
      }
    }
  }

  async findAll(hasProducts?: boolean, showOnApp?: boolean, store?: string): Promise<Category[]> {
    const filter: any = {};
    if (showOnApp !== undefined) {
      filter.showOnApp = showOnApp;
    }
    if (store) {
      filter.$or = [
        { store: new Types.ObjectId(store) },
        { store: null },
        { store: { $exists: false } }
      ];
    }
    if (hasProducts) {
      const productFilter: any = store ? { store: new Types.ObjectId(store) } : {};
      const activeCategories = await this.productModel.distinct('category', productFilter).exec();
      filter.name = { $in: activeCategories };
    }
    return this.categoryModel.find(filter).sort({ sortOrder: 1, name: 1 }).lean().exec() as any;
  }

  async create(dto: { name: string; icon?: string; image?: string; images?: string[]; sortOrder?: number; showOnApp?: boolean; store?: string; mainCategory?: string; mainCategoryIcon?: string }): Promise<Category> {
    const normalized = { ...dto } as any;
    if (normalized.images && Array.isArray(normalized.images)) {
      normalized.images = normalized.images.filter((img: any) => typeof img === 'string' && img.trim() !== '');
      if (!normalized.image && normalized.images.length > 0) {
        normalized.image = normalized.images[0];
      }
    } else if (normalized.image && typeof normalized.image === 'string') {
      normalized.images = [normalized.image];
    } else if (Array.isArray(normalized.image) && normalized.image.length > 0) {
      normalized.images = normalized.image.filter((img: any) => typeof img === 'string' && img.trim() !== '');
      normalized.image = normalized.images[0] || '';
    } else {
      normalized.images = [];
    }
    if (normalized.store) {
      normalized.store = new Types.ObjectId(normalized.store);
    }
    if (!normalized.mainCategoryIcon && normalized.mainCategory) {
      const existing = await this.categoryModel.findOne({ mainCategory: normalized.mainCategory }).exec();
      if (existing?.mainCategoryIcon) {
        normalized.mainCategoryIcon = existing.mainCategoryIcon;
      }
    }
    const created = new this.categoryModel(normalized);
    return created.save();
  }

  async update(id: string, dto: { name?: string; icon?: string; image?: string; images?: string[]; sortOrder?: number; showOnApp?: boolean; store?: string; mainCategory?: string; mainCategoryIcon?: string }): Promise<Category> {
    const normalized = { ...dto } as any;
    if (normalized.images !== undefined || normalized.image !== undefined) {
      if (normalized.images && Array.isArray(normalized.images)) {
        normalized.images = normalized.images.filter((img: any) => typeof img === 'string' && img.trim() !== '');
        if (!normalized.image && normalized.images.length > 0) {
          normalized.image = normalized.images[0];
        }
      } else if (normalized.image && typeof normalized.image === 'string') {
        normalized.images = [normalized.image];
      } else if (Array.isArray(normalized.image) && normalized.image.length > 0) {
        normalized.images = normalized.image.filter((img: any) => typeof img === 'string' && img.trim() !== '');
        normalized.image = normalized.images[0] || '';
      } else {
        normalized.images = [];
      }
    }
    if (normalized.store) {
      normalized.store = new Types.ObjectId(normalized.store);
    }
    const updated = await this.categoryModel
      .findByIdAndUpdate(id, normalized, { new: true, returnDocument: 'after' })
      .exec();
    if (!updated) throw new NotFoundException('Category not found');
    return updated;
  }

  async remove(id: string): Promise<void> {
    const res = await this.categoryModel.findByIdAndDelete(id).exec();
    if (!res) throw new NotFoundException('Category not found');
  }

  async updateMainCategoryIcon(mainCategory: string, icon: string, store?: string): Promise<{ success: boolean; modifiedCount: number }> {
    const trimmedCat = (mainCategory || '').trim();
    const trimmedIcon = (icon || '').trim();
    if (!trimmedCat) {
      throw new BadRequestException('mainCategory is required');
    }
    if (!trimmedIcon) {
      throw new BadRequestException('icon is required');
    }

    const escaped = trimmedCat.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const filter: any = { mainCategory: { $regex: new RegExp(`^${escaped}$`, 'i') } };
    if (store && typeof store === 'string' && Types.ObjectId.isValid(store.trim())) {
      filter.$or = [
        { store: new Types.ObjectId(store.trim()) },
        { store: null },
        { store: { $exists: false } }
      ];
    }

    const res = await this.categoryModel.updateMany(
      filter,
      { $set: { mainCategoryIcon: trimmedIcon } }
    ).exec();

    return { success: true, modifiedCount: res.modifiedCount };
  }

  async getMainCategories(store?: string): Promise<{ name: string; icon: string; count: number }[]> {
    const filter: any = {};
    if (store && typeof store === 'string' && Types.ObjectId.isValid(store.trim())) {
      filter.$or = [
        { store: new Types.ObjectId(store.trim()) },
        { store: null },
        { store: { $exists: false } }
      ];
    }
    const categories = await this.categoryModel.find(filter).exec();

    const defaults = [
      { name: 'Grocery & Kitchen', icon: 'basket-shopping' },
      { name: 'Snacks & Drinks', icon: 'cookie-bite' },
      { name: 'Beauty & Personal Care', icon: 'spray-can-sparkles' },
      { name: 'Electronics', icon: 'headphones' },
      { name: 'Gifting & Lifestyle', icon: 'gift' },
    ];
    const map = new Map<string, { icon: string; count: number }>();
    defaults.forEach((d) => map.set(d.name, { icon: d.icon, count: 0 }));

    categories.forEach((cat) => {
      const name = (cat.mainCategory || 'Grocery & Kitchen').trim();
      const existing = map.get(name);
      if (existing) {
        existing.count += 1;
        if (cat.mainCategoryIcon) existing.icon = cat.mainCategoryIcon;
      } else {
        map.set(name, {
          icon: cat.mainCategoryIcon || 'basket-shopping',
          count: 1,
        });
      }
    });

    const result: { name: string; icon: string; count: number }[] = [];
    map.forEach((val, name) => {
      result.push({ name, icon: val.icon, count: val.count });
    });
    return result;
  }

  async ensureCategoryExists(name: string, store?: string): Promise<Category | null> {
    const trimmedName = name.trim();
    if (!trimmedName) return null;
    const filter: any = { name: { $regex: new RegExp(`^${trimmedName}$`, 'i') } };
    if (store) {
      filter.store = new Types.ObjectId(store);
    } else {
      filter.$or = [{ store: null }, { store: { $exists: false } }];
    }
    let category = await this.categoryModel.findOne(filter).exec();
    if (!category) {
      category = new this.categoryModel({
        name: trimmedName,
        icon: '🏷️',
        store: store ? new Types.ObjectId(store) : undefined
      });
      await category.save();
    }
    return category;
  }

  async findOne(id: string): Promise<Category> {
    const category = await this.categoryModel.findById(id).exec();
    if (!category) throw new NotFoundException('Category not found');
    return category;
  }
}

