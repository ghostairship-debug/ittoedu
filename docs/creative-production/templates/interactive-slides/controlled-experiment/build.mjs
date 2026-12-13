import path from 'node:path';
import { assembleSlides } from '../../../works/light-boundary/slides-edition/assemble.mjs';
import * as experiment from './scenes.mjs';

const directory = path.resolve(process.argv[2] ?? 'output/interactive-slides-templates-20261121/controlled-experiment');
const port = Number(process.env.GUOLING_EXPERIMENT_TEMPLATE_PORT ?? 45665);
await assembleSlides(experiment, { directory, sourceRoot: import.meta.dirname, port });
