CREATE TRIGGER IF NOT EXISTS garmin_expiry_after_lease_insert AFTER INSERT ON leases
BEGIN
  DELETE FROM encrypted_records WHERE id IN (
    SELECT id FROM encrypted_records
    WHERE owner=NEW.owner AND expires_at<=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
    ORDER BY expires_at LIMIT 32
  );
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS garmin_expiry_after_lease_takeover AFTER UPDATE OF nonce ON leases WHEN OLD.nonce<>NEW.nonce
BEGIN
  DELETE FROM encrypted_records WHERE id IN (
    SELECT id FROM encrypted_records
    WHERE owner=NEW.owner AND expires_at<=CAST((julianday('now')-2440587.5)*86400000 AS INTEGER)
    ORDER BY expires_at LIMIT 32
  );
END;
