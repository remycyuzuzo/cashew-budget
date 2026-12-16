import { ok } from '../auth/owner-route';
import { ExamplesFailed, type TemplateService } from './templates';

export async function routeTemplates(
  templates: TemplateService, method: string, path: string[], owner: string, body: unknown,
) {
  const [id, action, ...rest] = path;
  if (rest.length) return null;
  if (!id) {
    if (method === 'GET') return ok(await templates.list(owner));
    if (method === 'POST') return ok(await templates.create(owner, body), 201);
    return null;
  }
  if (method === 'PATCH' && !action) return ok(await templates.update(owner, id, body));
  if (method !== 'POST') return null;
  if (id === 'preview' && !action) return ok(await templates.preview(owner, body));
  if (action === 'versions') return ok(await templates.addVersion(owner, id, body), 201);
  if (action !== 'publish') return null;
  try {
    return ok(await templates.publish(owner, id, body));
  } catch (error) {
    if (!(error instanceof ExamplesFailed)) throw error;
    return ok({ error: error.code, failed: error.failed }, error.status);
  }
}
