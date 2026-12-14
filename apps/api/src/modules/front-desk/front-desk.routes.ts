import { Router } from 'express';
import { PERMISSIONS, ROLES } from '@ehms/config';
import * as ctrl from './front-desk.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize, requireRoles } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import {
  checkInSchema,
  walkInCheckInSchema,
  checkOutSchema,
  frontDeskListQuerySchema,
  extendStaySchema,
  shortenStaySchema,
  moveRoomSchema,
  undoCheckInSchema,
} from './front-desk.schema';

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
router.post(
  '/:reservationId/extend',
  authorize(PERMISSIONS.FRONT_DESK_UPDATE),
  validate(extendStaySchema),
  ctrl.extendStay
);
router.post(
  '/:reservationId/shorten',
  authorize(PERMISSIONS.FRONT_DESK_UPDATE),
  validate(shortenStaySchema),
  ctrl.shortenStay
);
router.post(
  '/:reservationId/move',
  authorize(PERMISSIONS.FRONT_DESK_UPDATE),
  validate(moveRoomSchema),
  ctrl.moveRoom
);
router.post(
  '/:reservationId/undo-check-in',
  authorize(PERMISSIONS.FRONT_DESK_UPDATE),
  requireRoles(ROLES.HOTEL_MANAGER, ROLES.SUPER_ADMIN),
  validate(undoCheckInSchema),
  ctrl.undoCheckIn
);
router.get(
  '/arrivals',
  authorize(PERMISSIONS.FRONT_DESK_READ),
  validate(frontDeskListQuerySchema, 'query'),
  ctrl.getArrivals
);
router.get(
  '/departures',
  authorize(PERMISSIONS.FRONT_DESK_READ),
  validate(frontDeskListQuerySchema, 'query'),
  ctrl.getDepartures
);
router.get(
  '/in-house',
  authorize(PERMISSIONS.FRONT_DESK_READ),
  validate(frontDeskListQuerySchema, 'query'),
  ctrl.getInHouse
);
router.get('/room-rack', authorize(PERMISSIONS.FRONT_DESK_READ), ctrl.getRoomRack);
router.get('/summary', authorize(PERMISSIONS.FRONT_DESK_READ), ctrl.getSummary);

export default router;
