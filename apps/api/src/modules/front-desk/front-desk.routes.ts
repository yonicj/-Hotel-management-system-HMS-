import { Router } from 'express';
import { PERMISSIONS } from '@ehms/config';
import * as ctrl from './front-desk.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import { checkInSchema, walkInCheckInSchema, checkOutSchema } from './front-desk.schema';

const router = Router();
router.use(authenticate);

router.post(
  '/check-in/:reservationId',
  authorize(PERMISSIONS.FRONT_DESK_UPDATE),
  validate(checkInSchema),
  ctrl.checkIn
);
router.post(
  '/walk-in',
  authorize(PERMISSIONS.FRONT_DESK_UPDATE),
  validate(walkInCheckInSchema),
  ctrl.walkInCheckIn
);
router.post(
  '/check-out/:reservationId',
  authorize(PERMISSIONS.FRONT_DESK_UPDATE),
  validate(checkOutSchema),
  ctrl.checkOut
);
router.get('/arrivals', authorize(PERMISSIONS.FRONT_DESK_READ), ctrl.getArrivals);
router.get('/departures', authorize(PERMISSIONS.FRONT_DESK_READ), ctrl.getDepartures);
router.get('/in-house', authorize(PERMISSIONS.FRONT_DESK_READ), ctrl.getInHouse);
router.get('/room-rack', authorize(PERMISSIONS.FRONT_DESK_READ), ctrl.getRoomRack);

export default router;
