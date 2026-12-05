import { sqliteTable, text, integer } from 'drizzle-orm/sqlite-core';
export const records = sqliteTable('encrypted_records', { id: text('id').primaryKey(), owner: text('owner').notNull(), payload: text('payload').notNull() });
export const leases = sqliteTable('leases', { owner: text('owner').primaryKey(), nonce: text('nonce').notNull(), until: integer('until').notNull() });
