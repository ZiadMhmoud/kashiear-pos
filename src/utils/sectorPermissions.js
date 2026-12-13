import cjsModule from '../../shared/sectorPermissions.cjs';

const { getSectorPermissionCatalog, SECTOR_PERMISSION_PROFILES } = cjsModule;

export function getSectorPermissionMeta(sectorKey) {
  const catalog = getSectorPermissionCatalog(sectorKey);
  return {
    ...catalog,
    permissionSet: new Set(catalog.allPermissions),
    sensitive: new Set(catalog.sensitive),
  };
}

export { getSectorPermissionCatalog, SECTOR_PERMISSION_PROFILES };
