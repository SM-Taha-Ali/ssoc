// Change a workspace password. Run from the server folder:  node scripts/set-password.js "QuminAI"
// It changes the database in MONGODB_URI (server/.env).
import 'dotenv/config';
import readline from 'node:readline/promises';
import bcrypt from 'bcryptjs';
import mongoose from 'mongoose';
import { Company } from '../src/models/Company.js';

const name = process.argv[2];
if (!name || !process.env.MONGODB_URI) {
  console.error('Give the workspace name, and set MONGODB_URI in server/.env.');
  process.exit(1);
}

await mongoose.connect(process.env.MONGODB_URI);
console.log('Database host: ' + mongoose.connection.host + ', name: ' + mongoose.connection.name);

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
const password = (await rl.question('New password (12 or more characters, it will show on screen): ')).trim();
rl.close();

if (password.length < 12) {
  console.error('Too short. Nothing changed.');
  process.exitCode = 1;
} else {
  const result = await Company.updateOne(
    { companyKey: name.trim().toLowerCase() },
    { password: await bcrypt.hash(password, 10) }
  );
  console.log(result.matchedCount ? 'Password changed.' : 'No workspace has that name. Nothing changed.');
}
await mongoose.disconnect();
