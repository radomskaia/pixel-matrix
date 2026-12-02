// A matrix column's worker thread: compares the column it's given and posts the result back.

import { parentPort, workerData } from 'node:worker_threads';

import { type ColumnTask, reportColumn } from './report.ts';

if (!parentPort) {
  throw new Error('worker.ts runs only as a worker thread of writeMatrixReport()');
}

parentPort.postMessage(reportColumn(workerData as ColumnTask));
