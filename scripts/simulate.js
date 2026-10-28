// Runs the demo simulator against an already-running server. To run it inside the server
// instead, start the server with DEMO_SIMULATOR=1.
//
//   node scripts/simulate.js
//   SIM_SPEED=3 SIM_URL=http://localhost:3000 node scripts/simulate.js
//
// Press Ctrl+C to stop; the drivers sign out and their vehicles leave the map.
import { startSimulator } from '../src/simulator.js';

const baseUrl = process.env.SIM_URL || 'http://localhost:3000';
try {
    await fetch(baseUrl);
} catch (error) {
    console.log(`Could not reach ${baseUrl}. Start the server first (node server.js).`);
    process.exit(1);
}

const simulator = startSimulator({ baseUrl, speedFactor: Number(process.env.SIM_SPEED) || 1, log: console.log });
console.log(`Simulating the demo vehicles. Open ${baseUrl}/ to watch. Ctrl+C to stop.`);
process.on('SIGINT', async () => {
    console.log('\nStopping: signing the simulated drivers out.');
    await simulator.stop();
    process.exit(0);
});
