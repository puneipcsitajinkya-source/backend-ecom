import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { OrdersController } from './orders.controller';
import { OrdersService } from './orders.service';
import { Order, OrderSchema } from './order.schema';
import { Product, ProductSchema } from '../products/product.schema';
import { Category, CategorySchema } from '../categories/category.schema';
import { Store, StoreSchema } from '../stores/store.schema';
import { EmailService } from './email.service';
import { StoresModule } from '../stores/stores.module';
import { SettingsModule } from '../settings/settings.module';

@Module({
  imports: [
    MongooseModule.forFeature([
      { name: Order.name, schema: OrderSchema },
      { name: Product.name, schema: ProductSchema },
      { name: Category.name, schema: CategorySchema },
      { name: Store.name, schema: StoreSchema },
    ]),
    StoresModule,
    SettingsModule,
  ],
  controllers: [OrdersController],
  providers: [OrdersService, EmailService],
})
export class OrdersModule {}
