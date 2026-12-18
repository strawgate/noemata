import { mergeConfig } from 'vitest/config';
import config from '@noemata/dev-config/vitest/integration';

export default mergeConfig(config, {
  test: {
    name: 'noemata/integration',
    tags: [
      { name: 'keeper-deployment-1' },
      { name: 'keeper-deployment-2' },
      { name: 'keeper-deployment-3' },
      { name: 'keeper-deployment-4' },
    ],
    // Mute the CLI's clack `log.*` chrome so it does not pollute test output.
    setupFiles: ['./src/testing/silence_clack.ts'],
  },
});
