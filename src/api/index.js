const { Router } = require('express');
const emailsRouter   = require('./routes/emails');
const actionsRouter  = require('./routes/actions');
const runsRouter     = require('./routes/runs');
const driveRouter    = require('./routes/drive');
const sheetsRouter   = require('./routes/sheets');
const pipelineRouter = require('./routes/pipeline');
const equityRouter   = require('./routes/equity');
const inventoryRouter = require('./routes/inventory');
const ctaRouter       = require('./routes/cta');

const router = Router();

router.use('/emails',    emailsRouter);
router.use('/actions',   actionsRouter);
router.use('/runs',      runsRouter);
router.use('/drive',     driveRouter);
router.use('/sheets',    sheetsRouter);
router.use('/pipeline',  pipelineRouter);
router.use('/equity',    equityRouter);
router.use('/inventory', inventoryRouter);
router.use('/cta',       ctaRouter);

module.exports = router;
