import { startClientMonitoring } from '@/lib/monitoring/client-monitoring';

// Browser-side monitoring, loaded by Next before hydration (instrumentation-client file convention):
// the SDK is imported lazily after the page is idle (or on demand from an error boundary), with
// early window errors/rejections queued and replayed once. Without a DSN nothing is loaded or sent.
startClientMonitoring();
