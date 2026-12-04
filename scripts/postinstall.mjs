// Prepares WXT for development, and does nothing when WXT isn't installed:
// `npx -y github:Vadagon/cwsagent` installs this repository only to run the CLI.
import { existsSync } from 'node:fs';
import { execSync } from 'node:child_process';

if (existsSync(new URL('../node_modules/wxt/package.json', import.meta.url))) execSync('npx wxt prepare', { stdio: 'inherit' });
