import { getCfClearance } from "./clearance.js";

const url = process.argv[2] ?? "https://www.clingendael.org/publications";

const result = await getCfClearance({
  url,
  rotateOnFail: false,
});

console.log(JSON.stringify(result, null, 2));
if (!result.ok) process.exitCode = 1;
