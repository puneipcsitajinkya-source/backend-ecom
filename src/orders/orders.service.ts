import { Injectable, NotFoundException, BadRequestException, OnModuleInit } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { Model, Types } from 'mongoose';
import { Order, OrderDocument, OrderStatus } from './order.schema';
import { Product, ProductDocument } from '../products/product.schema';
import { Category, CategoryDocument } from '../categories/category.schema';
import { Store, StoreDocument } from '../stores/store.schema';
import { CreateOrderDto } from './dto/create-order.dto';
import { EmailService } from './email.service';
import { StoresService } from '../stores/stores.service';
import { SettingsService } from '../settings/settings.service';

@Injectable()
export class OrdersService implements OnModuleInit {
  constructor(
    @InjectModel(Order.name) private readonly orderModel: Model<OrderDocument>,
    @InjectModel(Product.name) private readonly productModel: Model<ProductDocument>,
    @InjectModel(Category.name) private readonly categoryModel: Model<CategoryDocument>,
    @InjectModel(Store.name) private readonly storeModel: Model<StoreDocument>,
    private readonly emailService: EmailService,
    private readonly storesService: StoresService,
    private readonly settingsService: SettingsService,
  ) {}

  async onModuleInit() {
    try {
      // Self-healing migration for orders where items are missing category
      const ordersToMigrate = await this.orderModel.find({
        $or: [
          { 'items.category': { $exists: false } },
          { 'items.category': '' },
          { 'items.category': null },
        ]
      }).exec();

      if (ordersToMigrate.length > 0) {
        console.log(`🧹 Migrating ${ordersToMigrate.length} orders to populate product categories...`);
        for (const order of ordersToMigrate) {
          await this.enrichOrderItems([order]);
          await this.orderModel.updateOne({ _id: order._id }, { $set: { items: order.items } });
        }
        console.log('✅ Order categories self-healing migration completed.');
      }
    } catch (err: any) {
      console.warn('Order migration warning:', err?.message || err);
    }
  }

  async create(dto: any): Promise<Order> {
    const orderData = { ...dto };
    if (!orderData.store && orderData.latitude && orderData.longitude) {
      const nearest = await this.storesService.findNearest(orderData.latitude, orderData.longitude);
      if (nearest.store) {
        orderData.store = (nearest.store as any)._id;
      }
    }

    // Verify if checkout is disabled for this store or globally
    const targetStore = orderData.store ? String(orderData.store) : undefined;
    const storeSettings = await this.settingsService.getSettings(targetStore);
    if (storeSettings && storeSettings.checkoutDisabled) {
      const bannerNotice = (storeSettings.banners as any[])?.find(b => b.isCheckoutNotice);
      const msg =
        bannerNotice?.message?.trim() ||
        bannerNotice?.subtitle?.trim() ||
        (storeSettings.checkoutDisabledMessage && storeSettings.checkoutDisabledMessage !== 'We are currently not accepting new orders. Please check back shortly!'
          ? storeSettings.checkoutDisabledMessage.trim()
          : '') ||
        storeSettings.checkoutDisabledMessage?.trim() ||
        'We are currently not accepting new orders. Please check back shortly!';
      throw new BadRequestException(msg);
    }

    // Enrich items with category, image, unit, brand from Product catalog if missing
    if (Array.isArray(orderData.items) && orderData.items.length > 0) {
      await this.enrichOrderItems([{ items: orderData.items }]);
    }

    const order = new this.orderModel(orderData);
    const savedOrder = await order.save();
    
    // Trigger email notification asynchronously to avoid blocking the client response
    this.emailService.sendNewOrderNotification(savedOrder).catch((err) => {
      console.error('Failed to trigger email notification:', err.message);
    });
    
    return savedOrder;
  }

  async findAll(store?: string): Promise<Order[]> {
    const filter = store ? { store: new Types.ObjectId(store) } : {};
    const orders = await this.orderModel.find(filter).populate('store').sort({ createdAt: -1 }).lean().exec();
    await this.enrichOrderItems(orders);
    return orders as any;
  }

  async findByCustomer(mobile: string): Promise<Order[]> {
    const orders = await this.orderModel.find({ mobile }).populate('store').sort({ createdAt: -1 }).lean().exec();
    await this.enrichOrderItems(orders);
    return orders as any;
  }

  async findOne(id: string, store?: string): Promise<Order> {
    const filter: any = { _id: id };
    if (store) {
      filter.store = new Types.ObjectId(store);
    }
    const order = await this.orderModel.findOne(filter).populate('store').lean().exec();
    if (!order) throw new NotFoundException('Order not found');
    await this.enrichOrderItems([order]);
    return order as any;
  }

  private async enrichOrderItems(orders: any[]): Promise<any[]> {
    if (!orders || orders.length === 0) return orders;

    const productIdsToFetch = new Set<string>();
    const namesToFetch = new Set<string>();

    const cleanName = (raw: string) => {
      if (!raw) return '';
      return String(raw).replace(/\s*\([^)]*\)\s*/g, ' ').replace(/\s+/g, ' ').trim().toLowerCase();
    };

    orders.forEach((order) => {
      (order.items || []).forEach((item: any) => {
        if (!item.category || item.category === 'General' || !item.image || !item.unit) {
          if (item.productId && Types.ObjectId.isValid(String(item.productId))) {
            productIdsToFetch.add(String(item.productId));
          }
          if (item.name) {
            const raw = String(item.name).trim();
            namesToFetch.add(raw);
            const cleaned = cleanName(raw);
            if (cleaned) namesToFetch.add(cleaned);
          }
        }
      });
    });

    if (productIdsToFetch.size === 0 && namesToFetch.size === 0) {
      return orders;
    }

    const queryOr: any[] = [];
    if (productIdsToFetch.size > 0) {
      queryOr.push({ _id: { $in: Array.from(productIdsToFetch).map((id) => new Types.ObjectId(id)) } });
    }
    if (namesToFetch.size > 0) {
      const nameArr = Array.from(namesToFetch);
      queryOr.push({ 'name.en': { $in: nameArr } });
      queryOr.push({ 'name.mr': { $in: nameArr } });
      nameArr.slice(0, 20).forEach((n) => {
        const escaped = n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        queryOr.push({ 'name.en': new RegExp(`^${escaped}$`, 'i') });
      });
    }

    try {
      const products = await this.productModel
        .find({ $or: queryOr }, { _id: 1, name: 1, category: 1, image: 1, images: 1, unit: 1, brand: 1, price: 1 })
        .lean()
        .exec();

      const prodById = new Map<string, any>();
      const prodByName = new Map<string, any>();

      products.forEach((p) => {
        prodById.set(String(p._id), p);
        if (p.name?.en) {
          prodByName.set(String(p.name.en).toLowerCase().trim(), p);
          prodByName.set(cleanName(p.name.en), p);
        }
        if (p.name?.mr) {
          prodByName.set(String(p.name.mr).toLowerCase().trim(), p);
          prodByName.set(cleanName(p.name.mr), p);
        }
      });

      orders.forEach((order) => {
        (order.items || []).forEach((item: any) => {
          let prod = item.productId ? prodById.get(String(item.productId)) : null;
          if (!prod && item.name) {
            const raw = String(item.name).toLowerCase().trim();
            prod = prodByName.get(raw) || prodByName.get(cleanName(raw));
          }

          if (prod) {
            if ((!item.category || item.category === 'General') && prod.category) {
              item.category = prod.category;
            }
            if (!item.image && (prod.image || prod.images?.[0])) {
              item.image = prod.image || prod.images?.[0];
            }
            if (!item.unit && prod.unit) {
              item.unit = prod.unit;
            }
            if (!item.brand && prod.brand) {
              item.brand = prod.brand;
            }
          }
          if (!item.category) {
            item.category = 'General';
          }
        });
      });
    } catch (err) {
      console.warn('Failed to enrich order items from products:', err);
    }

    return orders;
  }

  async updateStatus(id: string, status: OrderStatus, store?: string): Promise<Order> {
    const filter: any = { _id: id };
    if (store) {
      filter.store = new Types.ObjectId(store);
    }
    const order = await this.orderModel
      .findOneAndUpdate(filter, { status }, { new: true, returnDocument: 'after' })
      .populate('store')
      .exec();
    if (!order) throw new NotFoundException('Order not found or access denied');
    return order;
  }

  async getStats(store?: string): Promise<{
    total: number;
    pending: number;
    delivered: number;
    confirmed: number;
    outForDelivery: number;
    totalRevenue: number;
    deliveredRevenue: number;
  }> {
    const countFilter = (status?: OrderStatus) => {
      const f: any = {};
      if (store) f.store = new Types.ObjectId(store);
      if (status) f.status = status;
      return f;
    };

    const revMatch: any = {};
    if (store) revMatch.store = new Types.ObjectId(store);

    const delRevMatch: any = { status: OrderStatus.DELIVERED };
    if (store) delRevMatch.store = new Types.ObjectId(store);

    const [total, pending, delivered, confirmed, outForDelivery, revenueRes, deliveredRevenueRes] =
      await Promise.all([
        this.orderModel.countDocuments(countFilter()).exec(),
        this.orderModel.countDocuments(countFilter(OrderStatus.PENDING)).exec(),
        this.orderModel.countDocuments(countFilter(OrderStatus.DELIVERED)).exec(),
        this.orderModel.countDocuments(countFilter(OrderStatus.CONFIRMED)).exec(),
        this.orderModel.countDocuments(countFilter(OrderStatus.OUT_FOR_DELIVERY)).exec(),
        this.orderModel.aggregate([
          { $match: revMatch },
          { $group: { _id: null, total: { $sum: '$totalAmount' } } }
        ]).exec(),
        this.orderModel.aggregate([
          { $match: delRevMatch },
          { $group: { _id: null, total: { $sum: '$totalAmount' } } }
        ]).exec(),
      ]);

    const totalRevenue = revenueRes[0]?.total || 0;
    const deliveredRevenue = deliveredRevenueRes[0]?.total || 0;

    return {
      total,
      pending,
      delivered,
      confirmed,
      outForDelivery,
      totalRevenue: Number(totalRevenue.toFixed(2)),
      deliveredRevenue: Number(deliveredRevenue.toFixed(2)),
    };
  }

  async getCategorySalesReport(query: {
    store?: string;
    startDate?: string;
    endDate?: string;
    status?: string;
  }): Promise<any> {
    const { store, startDate, endDate, status } = query;

    // 1. Build Match Filter
    const match: any = {};
    if (store && Types.ObjectId.isValid(store)) {
      match.store = new Types.ObjectId(store);
    }

    // Status Filter
    if (status === 'all') {
      // Include all orders
    } else if (status === 'delivered') {
      match.status = OrderStatus.DELIVERED;
    } else if (status && status !== 'non_cancelled') {
      match.status = status;
    } else {
      // Default: exclude cancelled orders
      match.status = { $ne: OrderStatus.CANCELLED };
    }

    // Date Range Filter
    if (startDate || endDate) {
      match.createdAt = {};
      if (startDate) {
        const s = startDate.includes('T') ? new Date(startDate) : new Date(`${startDate}T00:00:00.000Z`);
        match.createdAt.$gte = s;
      }
      if (endDate) {
        const e = endDate.includes('T') ? new Date(endDate) : new Date(`${endDate}T23:59:59.999Z`);
        match.createdAt.$lte = e;
      }
    }

    // 2. Fetch Orders, Products, Categories, Stores in parallel
    const [orders, products, categories, stores] = await Promise.all([
      this.orderModel.find(match).populate('store').sort({ createdAt: -1 }).lean().exec(),
      this.productModel.find({}, { _id: 1, name: 1, category: 1, price: 1, image: 1 }).lean().exec(),
      this.categoryModel.find({}, { _id: 1, name: 1, icon: 1, image: 1, mainCategory: 1 }).lean().exec(),
      this.storeModel.find({}, { _id: 1, name: 1 }).lean().exec(),
    ]);

    // Fast Lookup Maps
    const prodMap = new Map<string, any>();
    products.forEach((p) => prodMap.set(String(p._id), p));

    const catMetaMap = new Map<string, any>();
    categories.forEach((c) => catMetaMap.set(c.name, c));

    const storeMap = new Map<string, any>();
    stores.forEach((s) => storeMap.set(String(s._id), s));

    // Category Sales Accumulator
    const catMap: Record<
      string,
      {
        category: string;
        icon: string;
        revenue: number;
        quantitySold: number;
        orders: Set<string>;
        productsMap: Record<string, { productId: string; name: string; quantity: number; revenue: number; image?: string }>;
      }
    > = {};

    // Daily Breakdown Accumulator
    const dailyMap: Record<
      string,
      {
        date: string;
        revenue: number;
        quantity: number;
        orders: Set<string>;
        categories: Record<string, { category: string; icon: string; revenue: number; quantity: number; orders: Set<string> }>;
      }
    > = {};

    // Stores Summary Accumulator
    const storeSummaryMap: Record<
      string,
      {
        storeId: string;
        storeName: string;
        revenue: number;
        quantity: number;
        orders: Set<string>;
        categories: Record<string, { category: string; revenue: number; quantity: number }>;
      }
    > = {};

    let totalRevenue = 0;
    let totalQuantity = 0;
    const distinctOrders = new Set<string>();

    for (const order of orders) {
      const orderId = String(order._id);
      distinctOrders.add(orderId);

      const storeId = order.store ? String((order.store as any)._id || order.store) : 'unassigned';
      const storeObj = (order.store as any)?.name ? order.store : storeMap.get(storeId);
      const storeName = storeObj?.name || 'Main Store';

      if (!storeSummaryMap[storeId]) {
        storeSummaryMap[storeId] = {
          storeId,
          storeName,
          revenue: 0,
          quantity: 0,
          orders: new Set(),
          categories: {},
        };
      }
      storeSummaryMap[storeId].orders.add(orderId);

      // Group date by YYYY-MM-DD
      const orderDate = new Date(order.createdAt || Date.now());
      const dateKey = orderDate.toISOString().slice(0, 10);

      if (!dailyMap[dateKey]) {
        dailyMap[dateKey] = {
          date: dateKey,
          revenue: 0,
          quantity: 0,
          orders: new Set(),
          categories: {},
        };
      }
      dailyMap[dateKey].orders.add(orderId);

      for (const item of (order.items || [])) {
        const p = prodMap.get(String(item.productId));
        const catName = item.category || p?.category || 'Uncategorized';
        const catMeta = catMetaMap.get(catName);
        const catIcon = catMeta?.icon || (catName === 'Fruit & vegitable' ? '🥦' : '🏷️');
        const qty = Number(item.quantity) || 1;
        const rev = Number((Number(item.price || 0) * qty).toFixed(2));

        totalRevenue += rev;
        totalQuantity += qty;

        // 1. Overall Category Aggregation
        if (!catMap[catName]) {
          catMap[catName] = {
            category: catName,
            icon: catIcon,
            revenue: 0,
            quantitySold: 0,
            orders: new Set(),
            productsMap: {},
          };
        }
        catMap[catName].revenue += rev;
        catMap[catName].quantitySold += qty;
        catMap[catName].orders.add(orderId);

        const prodKey = String(item.productId || item.name);
        if (!catMap[catName].productsMap[prodKey]) {
          let pName = item.name || 'Product';
          if (p?.name) {
            pName = typeof p.name === 'object' ? (p.name.en || p.name.mr) : p.name;
          }
          catMap[catName].productsMap[prodKey] = {
            productId: prodKey,
            name: pName,
            quantity: 0,
            revenue: 0,
            image: item.image || p?.image,
          };
        }
        catMap[catName].productsMap[prodKey].quantity += qty;
        catMap[catName].productsMap[prodKey].revenue += rev;

        // 2. Daily Aggregation
        dailyMap[dateKey].revenue += rev;
        dailyMap[dateKey].quantity += qty;
        if (!dailyMap[dateKey].categories[catName]) {
          dailyMap[dateKey].categories[catName] = {
            category: catName,
            icon: catIcon,
            revenue: 0,
            quantity: 0,
            orders: new Set(),
          };
        }
        dailyMap[dateKey].categories[catName].revenue += rev;
        dailyMap[dateKey].categories[catName].quantity += qty;
        dailyMap[dateKey].categories[catName].orders.add(orderId);

        // 3. Store Aggregation
        storeSummaryMap[storeId].revenue += rev;
        storeSummaryMap[storeId].quantity += qty;
        if (!storeSummaryMap[storeId].categories[catName]) {
          storeSummaryMap[storeId].categories[catName] = {
            category: catName,
            revenue: 0,
            quantity: 0,
          };
        }
        storeSummaryMap[storeId].categories[catName].revenue += rev;
        storeSummaryMap[storeId].categories[catName].quantity += qty;
      }
    }

    totalRevenue = Number(totalRevenue.toFixed(2));

    // Convert catMap to sorted array with percentages
    const categoriesList = Object.values(catMap)
      .map((c) => {
        const rev = Number(c.revenue.toFixed(2));
        const percentage = totalRevenue > 0 ? Number(((rev / totalRevenue) * 100).toFixed(1)) : 0;
        const avgPrice = c.quantitySold > 0 ? Number((rev / c.quantitySold).toFixed(2)) : 0;
        const topProducts = Object.values(c.productsMap)
          .map((pr) => ({ ...pr, revenue: Number(pr.revenue.toFixed(2)) }))
          .sort((a, b) => b.revenue - a.revenue);

        return {
          category: c.category,
          icon: c.icon,
          revenue: rev,
          quantitySold: c.quantitySold,
          ordersCount: c.orders.size,
          percentageOfTotal: percentage,
          averagePrice: avgPrice,
          productsCount: topProducts.length,
          products: topProducts,
        };
      })
      .sort((a, b) => b.revenue - a.revenue);

    // Convert dailyMap to sorted array (latest date first)
    const dailyBreakdown = Object.values(dailyMap)
      .map((d) => {
        const dayRev = Number(d.revenue.toFixed(2));
        const dayCats = Object.values(d.categories)
          .map((dc) => ({
            category: dc.category,
            icon: dc.icon,
            revenue: Number(dc.revenue.toFixed(2)),
            quantity: dc.quantity,
            ordersCount: dc.orders.size,
          }))
          .sort((a, b) => b.revenue - a.revenue);

        return {
          date: d.date,
          revenue: dayRev,
          quantity: d.quantity,
          ordersCount: d.orders.size,
          topCategory: dayCats[0]?.category || 'N/A',
          topCategoryRevenue: dayCats[0]?.revenue || 0,
          categories: dayCats,
        };
      })
      .sort((a, b) => b.date.localeCompare(a.date));

    // Convert storeSummaryMap to array
    const storesSummary = Object.values(storeSummaryMap)
      .map((s) => {
        const topCat = Object.entries(s.categories).sort((a, b) => b[1].revenue - a[1].revenue)[0];
        return {
          storeId: s.storeId,
          storeName: s.storeName,
          revenue: Number(s.revenue.toFixed(2)),
          quantity: s.quantity,
          ordersCount: s.orders.size,
          topCategory: topCat ? topCat[0] : 'N/A',
        };
      })
      .sort((a, b) => b.revenue - a.revenue);

    // Find top product overall
    let overallTopProduct: any = null;
    for (const c of categoriesList) {
      if (c.products && c.products.length > 0) {
        if (!overallTopProduct || c.products[0].revenue > overallTopProduct.revenue) {
          overallTopProduct = { ...c.products[0], category: c.category };
        }
      }
    }

    // Selected store name
    let targetStoreName = 'All Stores';
    if (store && storeMap.has(String(store))) {
      targetStoreName = storeMap.get(String(store)).name;
    }

    return {
      summary: {
        totalRevenue,
        totalQuantity,
        totalOrders: distinctOrders.size,
        totalCategories: categoriesList.length,
        averageOrderValue: distinctOrders.size > 0 ? Number((totalRevenue / distinctOrders.size).toFixed(2)) : 0,
        topCategory: categoriesList[0] || null,
        topProduct: overallTopProduct,
      },
      filter: {
        store: store || null,
        storeName: targetStoreName,
        startDate: startDate || null,
        endDate: endDate || null,
        status: status || 'non_cancelled',
      },
      categories: categoriesList,
      dailyBreakdown,
      storesSummary,
    };
  }
}
