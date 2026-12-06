import { sqliteTable, text, integer, index, primaryKey } from 'drizzle-orm/sqlite-core';

export const records = sqliteTable('encrypted_records', {
  id: text('id').primaryKey(),
  owner: text('owner').notNull(),
  payload: text('payload').notNull(),
  expiresAt: integer('expires_at'),
}, table => [index('records_owner_expiry').on(table.owner, table.expiresAt)]);

export const recordParts = sqliteTable('encrypted_record_parts', {
  id: text('id').notNull().references(() => records.id, { onDelete: 'cascade' }),
  part: integer('part').notNull(),
  payload: text('payload').notNull(),
}, table => [primaryKey({ columns: [table.id, table.part] })]);

export const leases = sqliteTable('leases', {
  owner: text('owner').primaryKey(), nonce: text('nonce').notNull(), until: integer('until').notNull(),
});
