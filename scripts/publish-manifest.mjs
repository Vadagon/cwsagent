// Moved to cli/lib/publish-manifest.mjs, which `cwsagent pack` runs. Kept so
// existing commands (`node scripts/publish-manifest.mjs <meta> --zip …`) still work.
await import('../cli/lib/publish-manifest.mjs');
