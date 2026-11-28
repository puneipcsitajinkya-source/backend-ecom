import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { ServeStaticModule } from '@nestjs/serve-static';
import * as dotenv from 'dotenv';
import { join } from 'path';
import './common/ensure-uploads';
import { ProductsModule } from './products/products.module';
import { OrdersModule } from './orders/orders.module';
import { CategoriesModule } from './categories/categories.module';
import { SettingsModule } from './settings/settings.module';
import { SubcategoriesModule } from './subcategories/subcategories.module';
import { FeedbackModule } from './feedback/feedback.module';
import { StoresModule } from './stores/stores.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { BackupModule } from './backup/backup.module';

dotenv.config();
dotenv.config({ path: join(process.cwd(), 'backend/.env') });
dotenv.config({ path: join(__dirname, '../.env') });

@Module({
  imports: [
    ServeStaticModule.forRoot({
      rootPath: join(process.cwd(), 'uploads'),
      serveRoot: '/uploads',
    }),
    MongooseModule.forRoot(process.env.MONGODB_URI!),
    ProductsModule,
    OrdersModule,
    CategoriesModule,
    SettingsModule,
    SubcategoriesModule,
    FeedbackModule,
    StoresModule,
    UsersModule,
    AuthModule,
    BackupModule,
  ],
})
export class AppModule {}
