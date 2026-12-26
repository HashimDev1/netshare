import { addShop, findShopPages, readRivalBoard, updateRivalBoard } from '../services/rivalBoardService.js';
import { getMorningPage, setMorningEmail } from '../services/morningEmailService.js';
import logger from '../lib/logger.js';

const handle = (work) => async (req, res) => {
  try { return res.json(await work(req)); } catch (error) {
    if (!error.status || error.status >= 500) logger.error({ err: error }, 'Content board request failed');
    return res.status(error.status || 500).json({ message: error.status ? error.message : 'That didn\'t work. Try again.', ...(error.code ? { code: error.code } : {}) });
  }
};

export const getRivalBoard = handle((req) => readRivalBoard({ clientId: req.user._id }));
export const changeRivalBoard = handle((req) => updateRivalBoard({ clientId: req.user._id, change: req.body }));
export const findRivalPages = handle((req) => findShopPages({ url: req.body?.url }));
export const addRivalSite = handle((req) => addShop({ clientId: req.user._id, pages: req.body?.pages, own: req.body?.own === true, idempotencyKey: req.get('Idempotency-Key') || null }));
export const getMorning = handle((req) => getMorningPage({ user: req.user }));
export const updateMorning = handle((req) => setMorningEmail({ user: req.user, enabled: req.body?.enabled, timeZone: req.body?.timeZone }));
