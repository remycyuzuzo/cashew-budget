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
