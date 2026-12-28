import { routes } from '../lib/routes.js';

const r = routes();
export const GET = r.messages, POST = r.write, DELETE = r.remove;
