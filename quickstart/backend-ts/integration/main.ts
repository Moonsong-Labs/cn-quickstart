// Runs the LocalNet integration suite. Importers use `run.ts`, so this file needs no
// `import.meta.main` check, which Node.js before 24.2 lacks.
import { runIntegration } from './run.ts';

await runIntegration();
