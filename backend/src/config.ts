import { z } from 'zod';

const configSchema = z.object({
  DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
  BETTER_AUTH_URL: z.url({ protocol: /^https?$/ }),
  BETTER_AUTH_SECRET: z.string().min(32),
});

export function requireConfig(env: NodeJS.ProcessEnv = process.env) {
  const parsed = configSchema.safeParse(env);
  if (!parsed.success) {
    // Only include variable names. Database URLs can contain passwords.
    throw new Error('Invalid server configuration: ' +
      parsed.error.issues.map(issue => issue.path.join('.')).join(', '));
  }
  const url = new URL(parsed.data.BETTER_AUTH_URL);
  if (url.origin !== parsed.data.BETTER_AUTH_URL ||
      (url.protocol !== 'https:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname))) {
    throw new Error('BETTER_AUTH_URL must be an HTTPS origin or loopback development origin');
  }
  return parsed.data;
}

const smsKeySchema = z.object({
  SMS_ENCRYPTION_KEY: z.string().regex(/^[0-9a-f]{64}$/i),
  SMS_FINGERPRINT_KEY: z.string().min(32),
});
export type SmsKeys = z.infer<typeof smsKeySchema>;

export function smsConfigured(env: NodeJS.ProcessEnv = process.env) {
  return smsKeySchema.safeParse(env).success;
}

// Separate from requireConfig so browser budgeting works before SMS is set up.
export function requireSmsKeys(env: NodeJS.ProcessEnv = process.env): SmsKeys {
  const parsed = smsKeySchema.safeParse(env);
  if (!parsed.success) {
    throw new Error('Invalid SMS configuration: ' +
      parsed.error.issues.map(issue => issue.path.join('.')).join(', '));
  }
  return parsed.data;
}
