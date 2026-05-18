import { textSummary } from "https://jslib.k6.io/k6-summary/0.0.2/index.js";

export function makeSummary(name) {
  return function (data) {
    return {
      [`/scripts/reports/${name}.json`]: JSON.stringify(data, null, 2),
      [`/scripts/reports/${name}.txt`]: textSummary(data, { indent: " ", enableColors: false }),
      stdout: textSummary(data, { indent: " ", enableColors: false }),
    };
  };
}
