import { Router } from 'express';
import { authenticateToken } from '../middleware/auth';
import { verifyLicense, SignedLicense } from '@enterprise-hms/modules';
import { getOrSetTenantCache } from '../utils/tenantCache';

const router = Router();

router.use(authenticateToken);

// GET /api/v1/licensing/status
router.get('/status', async (req, res, next) => {
  try {
    const tenantId = req.tenantId!;

    const { data: statusData } = await getOrSetTenantCache({
      tenantId,
      namespace: 'licensing:status',
      ttlSeconds: 60,
      loader: async () => {
        const setting = await req.prismaTenant.systemSetting.findFirst({
          where: { tenantId, key: 'license_signed_json' },
        });

        if (!setting || !setting.value) {
          return {
            isValid: false,
            isExpired: false,
            inGracePeriod: false,
            isReadOnly: true,
            daysRemaining: 0,
            error: 'NO_LICENSE_INSTALLED',
            message: 'No license installed for this tenant. System is running in read-only mode for safety.',
          };
        }

        const signedLicense = JSON.parse(setting.value) as SignedLicense & {
          revoked?: boolean;
          revokedReason?: string;
        };

        if (signedLicense.revoked) {
          return {
            isValid: false,
            isExpired: true,
            inGracePeriod: false,
            isReadOnly: true,
            readOnly: true,
            daysRemaining: 0,
            revoked: true,
            revokedReason: signedLicense.revokedReason || null,
            expiringSoon: false,
            error: 'LICENSE_REVOKED',
            reason: 'LICENSE_REVOKED',
            clientId: signedLicense.payload?.clientId,
            clientName: signedLicense.payload?.clientName,
            modules: signedLicense.payload?.modules || [],
            limits: signedLicense.payload?.limits || null,
            issuedAt: signedLicense.payload?.issuedAt,
            expiresAt: signedLicense.payload?.expiresAt,
          };
        }

        const verification = verifyLicense(signedLicense);

        return {
          ...verification,
          revoked: false,
          expiringSoon: verification.isValid && verification.daysRemaining <= 30,
          clientId: signedLicense.payload.clientId,
          clientName: signedLicense.payload.clientName,
          modules: signedLicense.payload.modules,
          limits: signedLicense.payload.limits,
          issuedAt: signedLicense.payload.issuedAt,
          expiresAt: signedLicense.payload.expiresAt,
        };
      },
    });

    res.json({ success: true, data: statusData });
  } catch (error) {
    next(error);
  }
});

export default router;
