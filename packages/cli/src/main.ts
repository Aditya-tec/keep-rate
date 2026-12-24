// Entry point of the bundled CLI.
import { processIo } from './process-io';
import { run } from './run';

// A closed pipe (`keeprate | head`) is not an error.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') throw error;
});

process.exitCode = await run(processIo());
