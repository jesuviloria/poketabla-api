import { randomUUID } from 'node:crypto';

export function recordAudit(draft, req, actor, action, targetType, targetId, details = {}) {
  (draft.auditLogs ??= []).push({
    id: randomUUID(), createdAt: new Date().toISOString(), actorUserId: actor?.id ?? null, actorEmail: actor?.email ?? null,
    action, targetType, targetId, ip: req.ip ?? null, details
  });
}
