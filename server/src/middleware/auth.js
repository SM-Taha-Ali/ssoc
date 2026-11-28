import jwt from 'jsonwebtoken';
import { Company } from '../models/Company.js';
import { IntegrationConfig } from '../models/IntegrationConfig.js';

// Read when used: dotenv runs only after this module has been imported.
function jwtSecret() {
  const secret = process.env.JWT_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error('JWT_SECRET is missing or shorter than 32 characters. Set it in server/.env or in your host settings.');
  }
  return secret;
}

export async function requireAuth(req, res, next) {
  try {
    const authHeader = req.headers.authorization;
    if (!authHeader || !authHeader.startsWith('Bearer ')) {
      return res.status(401).json({ error: 'Authentication required. Please sign in to your company workspace.' });
    }

    const token = authHeader.split(' ')[1];
    if (!token) {
      return res.status(401).json({ error: 'Invalid authentication token.' });
    }

    const secret = jwtSecret(); // outside the inner try: a missing secret is a server error, not a bad login
    let decoded;
    try {
      decoded = jwt.verify(token, secret);
    } catch (err) {
      return res.status(401).json({ error: 'Session expired or invalid token. Please sign in again.' });
    }

    const company = await Company.findById(decoded.companyId).select('_id companyName companyKey').lean();
    if (!company) {
      return res.status(401).json({ error: 'Company workspace not found.' });
    }

    req.company = company;
    req.companyId = company._id;
    next();
  } catch (err) {
    console.error('[Auth Middleware Error]:', err);
    res.status(500).json({ error: 'Authentication verification failure.' });
  }
}

export function generateToken(company) {
  return jwt.sign(
    {
      companyId: company._id,
      companyName: company.companyName
    },
    jwtSecret(),
    { expiresIn: '30d' }
  );
}

const MIN_WEBHOOK_SECRET_LENGTH = 16;

// Webhooks have no login, so the saved secret is the only thing that picks the workspace.
export async function requireWebhookSecret(req, res, next) {
  try {
    const secret = req.headers['x-webhook-secret'] || req.query.secret;
    // The string check also blocks query objects such as ?secret[$ne]=x
    if (typeof secret !== 'string' || secret.length < MIN_WEBHOOK_SECRET_LENGTH) {
      return res.status(401).json({ success: false, error: 'A webhook secret of at least 16 characters is required.' });
    }

    const matches = await IntegrationConfig.find({ inboundWebhookSecret: secret }).select('companyId').limit(2).lean();
    if (matches.length !== 1 || !matches[0].companyId) {
      return res.status(401).json({ success: false, error: 'Invalid webhook secret.' });
    }

    req.companyId = matches[0].companyId;
    next();
  } catch (err) {
    console.error('[Webhook Auth Error]:', err);
    res.status(500).json({ success: false, error: 'Webhook verification failure.' });
  }
}
