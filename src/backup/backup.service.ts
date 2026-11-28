import { Injectable, BadRequestException } from '@nestjs/common';
import { InjectConnection } from '@nestjs/mongoose';
import { Connection, Types } from 'mongoose';

@Injectable()
export class BackupService {
  constructor(@InjectConnection() private readonly connection: Connection) {}

  private readonly collectionsToBackup = [
    'stores',
    'categories',
    'subcategories',
    'products',
    'settings',
    'users',
    'orders',
    'feedback',
    'banners',
  ];

  async exportAll() {
    const db = this.connection.db;
    if (!db) {
      throw new BadRequestException('Database connection is not available');
    }

    const backupData: Record<string, any[]> = {};
    const counts: Record<string, number> = {};

    for (const colName of this.collectionsToBackup) {
      try {
        const docs = await db.collection(colName).find({}).toArray();
        backupData[colName] = docs;
        counts[colName] = docs.length;
      } catch (err) {
        console.warn(`Could not export collection ${colName}:`, err);
        backupData[colName] = [];
        counts[colName] = 0;
      }
    }

    return {
      version: '1.0',
      exportDate: new Date().toISOString(),
      appName: 'FirstMart',
      database: db.databaseName,
      counts,
      data: backupData,
    };
  }

  async restoreAll(payload: any) {
    const db = this.connection.db;
    if (!db) {
      throw new BadRequestException('Database connection is not available');
    }

    if (!payload || !payload.data || typeof payload.data !== 'object') {
      throw new BadRequestException('Invalid backup payload. Missing "data" object.');
    }

    const restoredCounts: Record<string, number> = {};

    for (const [colName, docs] of Object.entries(payload.data)) {
      if (!Array.isArray(docs) || docs.length === 0) continue;

      const col = db.collection(colName);
      let count = 0;

      for (const rawDoc of docs) {
        if (!rawDoc || typeof rawDoc !== 'object') continue;
        const { _id, ...rest } = rawDoc as any;
        let docId = _id;
        if (typeof _id === 'string' && _id.length === 24 && Types.ObjectId.isValid(_id)) {
          try {
            docId = new Types.ObjectId(_id);
          } catch {}
        }

        // Preserve store ObjectId if stringified
        if (rest.store && typeof rest.store === 'string' && rest.store.length === 24 && Types.ObjectId.isValid(rest.store)) {
          try {
            rest.store = new Types.ObjectId(rest.store);
          } catch {}
        }

        if (docId) {
          await col.updateOne({ _id: docId }, { $set: rest }, { upsert: true });
        } else {
          await col.insertOne(rest);
        }
        count++;
      }

      restoredCounts[colName] = count;
    }

    return {
      success: true,
      message: 'Database backup restored successfully',
      restoredCounts,
      timestamp: new Date().toISOString(),
    };
  }
}
