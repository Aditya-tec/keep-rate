// KeepRate API Worker. A Worker entry module may only export handlers, so the code lives in app.ts.
import { createApp } from './app';
import type { Env } from './env';

export default createApp() satisfies ExportedHandler<Env>;
