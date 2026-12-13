// A working day in seven minutes: quiet, a rush, quiet again.
// The number of requests per second is fixed by the test, not by the server.
import http from 'k6/http';
import { check } from 'k6';

const TARGET = __ENV.TARGET || 'http://picalc:8080';
const TERMS = __ENV.TERMS || '100000';
const PEAK = Number(__ENV.PEAK || 25);   // requests per second at the peak

export const options = {
  scenarios: {
    rush: {
      executor: 'ramping-arrival-rate',
      startRate: 5,
      timeUnit: '1s',
      preAllocatedVUs: 50,
      maxVUs: 400,
      stages: [
        { duration: '1m', target: 5 },      // quiet: one pod is enough
        { duration: '2m', target: PEAK },   // the rush begins
        { duration: '2m', target: PEAK },   // the rush
        { duration: '30s', target: 5 },     // over
        { duration: '1m30s', target: 5 },   // quiet again
      ],
    },
  },
};

export default function () {
  const res = http.get(`${TARGET}/?n=${TERMS}`, { timeout: '10s' });
  check(res, { 'status is 200': (r) => r.status === 200 });
}
