// Device access, as Settings at the PC drives it (docs/SPEC.md, Device access): turning it on and
// off, pairing a phone, and removing phones. These carry the app's token like every route of the
// app's API, and none is on the phone listener's list, so a phone can never pair or remove one.
import { PhoneConfirmRequest, PhoneEnabledRequest } from '@fd/shared';
import { readJson, sendJson } from '../http-body.js';
import type { FixedRoute, Route } from './types.js';

export const PHONE_ROUTES: Route[] = [
  {
    pattern: /^\/phone\/devices\/([^/]+)$/,
    takes: (method) => method === 'DELETE',
    handle: async ({ res, services }, match) => {
      const id = decodeURIComponent(match[1] as string);
      if (!(await services.phone.remove(id))) {
        sendJson(res, 404, { error: 'That device is not paired.' });
        return;
      }
      sendJson(res, 200, services.phone.state());
    },
  },
];

export const PHONE_PATHS: Record<string, FixedRoute> = {
  '/phone': {
    GET: ({ res, services }) => sendJson(res, 200, services.phone.state()),
  },
  '/phone/enabled': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, PhoneEnabledRequest);
      if (!body) return;
      await services.phone.setEnabled(body.enabled);
      sendJson(res, 200, services.phone.state());
    },
  },
  '/phone/pairing': {
    // Start a pairing: the state carries its code, for the QR.
    POST: ({ res, services }) => sendJson(res, 200, services.phone.startPairing()),
    DELETE: ({ res, services }) => {
      services.phone.cancelPairing();
      sendJson(res, 200, services.phone.state());
    },
  },
  '/phone/pairing/confirm': {
    // The user's answer to the phone that gave the code, after reading its name and login.
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, PhoneConfirmRequest);
      if (!body) return;
      if (!services.phone.confirm(body.allow)) {
        sendJson(res, 404, { error: 'No device is waiting to be confirmed.' });
        return;
      }
      sendJson(res, 200, services.phone.state());
    },
  },
  '/phone/devices': {
    DELETE: async ({ res, services }) => {
      await services.phone.removeAll();
      sendJson(res, 200, services.phone.state());
    },
  },
};
