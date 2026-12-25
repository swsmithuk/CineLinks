// For the end-to-end tests: a Screen Test's solution and answer (run with vite-node; prints JSON).
import { stNumber, stSolution } from "../src/engine/screentest";
import { stPuzzle } from "../src/screentest";

const n = Number(process.argv[2]) || stNumber(Date.now());
console.log(JSON.stringify({ n, solution: stSolution(n, 5), solution4: stSolution(n, 4), solution3: stSolution(n, 3), answer: stPuzzle(n).photo.name, choices: stPuzzle(n).choices }));
