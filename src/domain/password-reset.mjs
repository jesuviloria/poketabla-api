import { createHash } from 'node:crypto';

export const resetTokenHash = (token) => createHash('sha256').update(token).digest('hex');

export function clearPasswordReset(user) {
  delete user.passwordResetTokenHash;
  delete user.passwordResetExpiresAt;
  delete user.passwordResetRequestedAt;
}
