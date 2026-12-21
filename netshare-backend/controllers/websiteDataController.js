import mongoose from 'mongoose';
import { getWebsiteData, getWebsitePage, listWebsiteData, removeWebsiteData, startWebsiteData, stopWebsiteData, websiteDataCsv, websiteDataQuote } from '../services/websiteDataService.js';

const answer = (work, status = 200) => async (req, res) => {
  try {
    if ([req.params.id, req.params.pageId].some((id) => id !== undefined && !mongoose.isValidObjectId(id))) return res.status(404).json({ message: 'This website was not found' });
    return res.status(status).json(await work({ clientId: req.user._id, id: req.params.id, pageId: req.params.pageId, input: req.body }));
  } catch (error) {
    return res.status(error.status || 500).json({ message: error.status ? error.message : 'The website data could not be loaded' });
  }
};

export const quoteHandler = answer(websiteDataQuote);
export const listHandler = answer(async (args) => ({ websites: await listWebsiteData(args) }));
export const startHandler = answer(startWebsiteData, 201);
export const detailHandler = answer(getWebsiteData);
export const pageHandler = answer(getWebsitePage);
export const stopHandler = answer(stopWebsiteData);
export const removeHandler = answer(async (args) => { await removeWebsiteData(args); return { removed: true }; });

export const csvHandler = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) return res.status(404).json({ message: 'This website was not found' });
    const file = await websiteDataCsv({ id: req.params.id, clientId: req.user._id, table: req.query.table });
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${file.name}"`);
    return res.send(file.body);
  } catch (error) { return res.status(error.status || 500).json({ message: error.status ? error.message : 'The file could not be made' }); }
};
