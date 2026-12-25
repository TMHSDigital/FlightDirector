// Connected apps, as Settings at the PC drives them (docs/SPEC.md, Connected apps; #691). These
// carry the app's own token, and none is on the phone listener's list.
import {
  AppAnswersRequest,
  AppDigitsRequest,
  AppsFieldRequest,
  AppsLabelRequest,
  AppsOnRequest,
} from '@fd/shared';
import { readJson, sendJson } from '../http-body.js';
import type { FixedRoute, Route } from './types.js';

export const APPS_ROUTES: Route[] = [
  // Whether this app may answer cards by voice (#712): the user's switch.
  {
    pattern: /^\/apps\/paired\/([^/]+)\/answers$/,
    takes: (method) => method === 'POST',
    handle: async ({ req, res, services }, match) => {
      const body = await readJson(req, res, AppAnswersRequest);
      if (!body) return;
      if (!(await services.apps.setAnswers(decodeURIComponent(match[1] as string), body.on))) {
        sendJson(res, 404, { error: 'That app is not connected.' });
        return;
      }
      sendJson(res, 200, services.apps.state());
    },
  },
  {
    pattern: /^\/apps\/paired\/([^/]+)$/,
    takes: (method) => method === 'DELETE',
    handle: async ({ res, services }, match) => {
      if (!(await services.apps.remove(decodeURIComponent(match[1] as string)))) {
        sendJson(res, 404, { error: 'That app is not connected.' });
        return;
      }
      sendJson(res, 200, services.apps.state());
    },
  },
];

export const APPS_PATHS: Record<string, FixedRoute> = {
  '/apps': { GET: ({ res, services }) => sendJson(res, 200, services.apps.state()) },
  '/apps/on': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, AppsOnRequest);
      if (!body) return;
      await services.apps.setOn(body.on);
      sendJson(res, 200, services.apps.state());
    },
  },
  '/apps/label': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, AppsLabelRequest);
      if (!body) return;
      await services.apps.setLabel(body.label);
      sendJson(res, 200, services.apps.state());
    },
  },
  // Whether an app may act (#691): the user's answer, and End now.
  '/apps/acts': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, AppDigitsRequest);
      if (!body) return;
      const refused = await services.apps.acts.allow(body.digits);
      if (refused) sendJson(res, 409, { error: refused });
      else sendJson(res, 200, {});
    },
    DELETE: ({ res, services }) => {
      services.apps.acts.refuse();
      services.apps.acts.end('ended');
      sendJson(res, 200, {});
    },
  },
  '/apps/acts/field': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, AppsFieldRequest);
      if (!body) return;
      services.apps.acts.fieldFocused(body.focused);
      sendJson(res, 200, {});
    },
  },
  '/apps/acts/again': {
    // Counts only from a real mouse or keyboard, as the digits that let an app act do.
    POST: async ({ res, services }) => {
      const refused = await services.apps.acts.askAgain();
      if (refused) sendJson(res, 409, { error: refused });
      else sendJson(res, 200, {});
    },
  },
  '/apps/acts/log': {
    GET: async ({ res, services }) => sendJson(res, 200, await services.apps.actsLog()),
    DELETE: async ({ res, services }) => {
      await services.apps.clearLog();
      sendJson(res, 200, {});
    },
  },
  '/apps/notice': {
    DELETE: ({ res, services }) => {
      services.apps.dismissNotice();
      sendJson(res, 200, services.apps.state());
    },
  },
  '/apps/pairing': {
    POST: async ({ res, services }) => {
      await services.apps.startPairing();
      sendJson(res, 200, services.apps.state());
    },
    DELETE: ({ res, services }) => {
      services.apps.cancelPairing();
      sendJson(res, 200, services.apps.state());
    },
  },
  '/apps/pairing/digits': {
    POST: async ({ req, res, services }) => {
      const body = await readJson(req, res, AppDigitsRequest);
      if (!body) return;
      const refused = await services.apps.digits(body.digits);
      if (refused) sendJson(res, 409, { error: refused });
      else sendJson(res, 200, services.apps.state());
    },
  },
};
