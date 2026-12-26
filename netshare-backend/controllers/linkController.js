import { previewLink } from '../services/linkPreviewService.js';

export const previewLinkHandler = async (req, res) => {
  try {
    return res.json(await previewLink({ url: req.body?.url }));
  } catch (error) {
    return res.status(error.status || 500).json({ message: error.status ? error.message : 'The link could not be opened' });
  }
};
