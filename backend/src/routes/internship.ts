import { Router } from 'express';
import { z } from 'zod';
import { prisma } from '../lib/prisma';
import { authorize } from '../middleware/authorize';
import { validatePlayerAlive } from '../middleware/validatePlayerAlive';
import { INTERNSHIP_ACTION } from '../lib/internship';
import { executeActions } from './actions';

const router = Router();
const schema = z.object({ gameSessionId: z.string().min(1), internshipType: z.enum(['Humanities', 'Math', 'Science', 'Technology']) });

router.post('/execute', authorize, validatePlayerAlive, async (req, res): Promise<void> => {
  const request = schema.safeParse(req.body);
  if (!request.success) { res.status(400).json({ error: 'Choose a valid internship.' }); return; }
  const { gameSessionId, internshipType } = request.data;
  try {
    const action = await prisma.action.findUniqueOrThrow({ where: { name: INTERNSHIP_ACTION } });
    req.body = { gameSessionId, actions: [{ actionId: action.id, selectedOption: internshipType, timeBlocks: action.minTimeBlocks }] };
    await executeActions(req, res);
  } catch (error) {
    console.error('[internship/execute]', error);
    res.status(500).json({ error: 'Could not complete internship.' });
  }
});

export default router;
