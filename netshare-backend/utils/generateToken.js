import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import config from '../config/env.js';

const generateToken = (userOrId, version) => {
  let id = userOrId;
  let authorizationVersion = version;

  if (userOrId && typeof userOrId === 'object' && userOrId._id) {
    id = userOrId._id;
    if (authorizationVersion === undefined && typeof userOrId.authorizationVersion === 'number') {
      authorizationVersion = userOrId.authorizationVersion;
    }
  }

  const payload = {
    id,
    jti: crypto.randomUUID(),
  };

  if (typeof authorizationVersion === 'number') {
    payload.authorizationVersion = authorizationVersion;
  }

  return jwt.sign(
    payload,
    config.jwt.secret,
    {
      algorithm: 'HS256',
      expiresIn: config.jwt.expiresIn,
    }
  );
};

export default generateToken;
