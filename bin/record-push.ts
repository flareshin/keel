import { recordPushes } from '../lib/evidence/record_push.ts';
import { readStdinText } from '../lib/evidence/stdio.ts';

recordPushes(process.cwd(), readStdinText());
