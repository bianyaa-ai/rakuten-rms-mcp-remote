import { runDashboardSalesProducer } from './dashboard-sales-producer.js';
// Explicit one-shot command only. No automatic start, no network, no secrets or payload in logs.
runDashboardSalesProducer().then(status => console.log('dashboard sales producer: ' + status)).catch(() => {
  console.error('dashboard sales producer: failed; previous snapshot retained where publication did not complete');
  process.exitCode = 1;
});
