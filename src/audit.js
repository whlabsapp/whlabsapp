// Append-only record of who did what, from which tablet.
export async function audit(db, req, action, { entity = null, entityId = null, detail = null, userId } = {}) {
  await db.query(
    `INSERT INTO audit_log (user_id, device_id, action, entity, entity_id, detail, ip)
     VALUES ($1, $2, $3, $4, $5, $6, $7)`,
    [
      userId !== undefined ? userId : req?.user?.id ?? null,
      req?.device?.id ?? null,
      action,
      entity,
      entityId === null ? null : String(entityId),
      detail === null ? null : JSON.stringify(detail),
      req?.ip ?? null,
    ],
  );
}
