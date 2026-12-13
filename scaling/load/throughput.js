// How many requests per second can the server answer at most?
// VUS virtual users send requests one after another, without a pause:
// each one waits for the answer, then sends the next request.
//   VUS       parallel users (default 20)
//   DURATION  how long (default 30s)
//   TERMS     terms per calculation, i.e. CPU per request (default 100000)
import http from 'k6/http';
import { check } from 'k6';

const TARGET = __ENV.TARGET || 'http://picalc:8080';
const TERMS = __ENV.TERMS || '100000';

export const options = {
  vus: Number(__ENV.VUS || 20),
  duration: __ENV.DURATION || '30s',
};

export default function () {
  const res = http.get(`${TARGET}/?n=${TERMS}`, { timeout: '20s' });
  check(res, { 'status is 200': (r) => r.status === 200 });
}
