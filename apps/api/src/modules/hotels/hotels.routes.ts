import { Router } from 'express';
import { PERMISSIONS, ROLES } from '@ehms/config';
import * as ctrl from './hotels.controller';
import { authenticate } from '../../shared/middleware/authenticate';
import { authorize, requireRoles } from '../../shared/middleware/authorize';
import { validate } from '../../shared/middleware/validate';
import { updateHotelSchema } from './hotels.schema';

const managerOrAdmin = requireRoles(ROLES.SUPER_ADMIN, ROLES.HOTEL_MANAGER);

export const singleHotelRouter = Router();
singleHotelRouter.use(authenticate);
singleHotelRouter.get('/', managerOrAdmin, authorize(PERMISSIONS.HOTELS_READ), ctrl.getMyHotel);
singleHotelRouter.patch(
  '/',
  managerOrAdmin,
  authorize(PERMISSIONS.HOTELS_UPDATE),
  validate(updateHotelSchema),
  ctrl.updateMyHotel
);

const router = Router();
router.use(authenticate);
router.get('/', managerOrAdmin, authorize(PERMISSIONS.HOTELS_READ), ctrl.getHotels);
router.get('/:id', managerOrAdmin, authorize(PERMISSIONS.HOTELS_READ), ctrl.getHotelById);
router.put(
  '/:id',
  managerOrAdmin,
  authorize(PERMISSIONS.HOTELS_UPDATE),
  validate(updateHotelSchema),
  ctrl.updateHotel
);
router.patch(
  '/:id',
  managerOrAdmin,
  authorize(PERMISSIONS.HOTELS_UPDATE),
  validate(updateHotelSchema),
  ctrl.updateHotel
);

export default router;
