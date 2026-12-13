// A fixed number of requests per second, however fast the server answers.
//   RATE      requests per second (default 20)
//   DURATION  how long (default 2m)
//   TERMS     terms per calculation, i.e. CPU per request (default 100000)
import http from 'k6/http';
import { check } from 'k6';

const TARGET = __ENV.TARGET || 'http://picalc:8080';
const TERMS = __ENV.TERMS || '100000';

export const options = {
  scenarios: {
    constant: {
      executor: 'constant-arrival-rate',
      rate: Number(__ENV.RATE || 20),
      timeUnit: '1s',
      duration: __ENV.DURATION || '2m',
      preAllocatedVUs: 50,
      maxVUs: 400,
    },
  },
};

export default function () {
  const res = http.get(`${TARGET}/?n=${TERMS}`, { timeout: '10s' });
  check(res, { 'status is 200': (r) => r.status === 200 });
}
