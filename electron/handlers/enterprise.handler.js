const { safeHandle } = require('./safeHandle');
const enterpriseService = require('../services/enterprise.service');
const authService = require('../services/auth.service');
const centralClient = require('../services/centralClient.service');

function registerEnterpriseHandlers() {
  safeHandle('enterprise:getModules', () => {
    return enterpriseService.getModules();
  });

  safeHandle('enterprise:setModuleEnabled', (event, payload) => {
    authService.requireAdmin();
    const { key, isEnabled } = payload || {};
    return enterpriseService.setModuleEnabled(key, isEnabled);
  });

  safeHandle('enterprise:getProfiles', () => {
    return enterpriseService.getBusinessProfiles();
  });


  safeHandle('enterprise:getActiveProfile', () => {
    return enterpriseService.getActiveBusinessProfile();
  });

  safeHandle(
    'enterprise:getActiveConfiguration',
    () => enterpriseService.getActiveBusinessConfiguration(),
    {
      authorize: async (event) => {
        const remoteSession = await centralClient.getSession();
        if (!remoteSession) {
          authService.requireAuth(event?.sender?.id ?? 'default');
        }
      },
    },
  );

  safeHandle('enterprise:setActiveProfile', (event, profileKey) => {
    authService.requireAdmin();
    return enterpriseService.setActiveBusinessProfile(profileKey);
  });

  safeHandle('enterprise:getAttributeDefs', (event, profileKey) => {
    return enterpriseService.getAttributeDefinitions(profileKey);
  });

  safeHandle('enterprise:createAttributeDef', (event, data) => {
    authService.requireAdmin();
    return enterpriseService.createAttributeDefinition(data);
  });

  safeHandle('enterprise:getVariantAttributeValues', (event, variantId) => {
    return enterpriseService.getVariantAttributeValues(variantId);
  });

  safeHandle('enterprise:saveVariantAttributeValues', (event, payload) => {
    authService.requireAdmin();
    const { variantId, valuesMap } = payload || {};
    return enterpriseService.saveVariantAttributeValues(variantId, valuesMap);
  });

  safeHandle('enterprise:getAutomations', () => {
    return enterpriseService.getAutomationRules();
  });

  safeHandle('enterprise:createAutomation', (event, data) => {
    authService.requireAdmin();
    return enterpriseService.createAutomationRule(data);
  });

  safeHandle('enterprise:setAutomationEnabled', (event, payload) => {
    authService.requireAdmin();
    const { id, isEnabled } = payload || {};
    return enterpriseService.setAutomationRuleEnabled(id, isEnabled);
  });

  safeHandle('enterprise:getPermissionCatalog', () => {
    authService.requireAdmin();
    return enterpriseService.getPermissionCatalog();
  });

  safeHandle('enterprise:getRoles', () => {
    return enterpriseService.getRoles();
  });

  safeHandle('enterprise:createRole', (event, payload) => {
    authService.requireAdmin();
    const { roleKey, roleName, description } = payload || {};
    return enterpriseService.createRole(roleKey, roleName, description);
  });

  safeHandle('enterprise:setRolePermissions', (event, payload) => {
    authService.requireAdmin();
    const { roleKey, permissions } = payload || {};
    return enterpriseService.setRolePermissions(roleKey, permissions);
  });

  safeHandle('system:getLoadBalancerDiagnostics', () => {
    authService.requireAdmin();
    const loadBalancer = require('../services/loadBalancer.service');
    return loadBalancer.getDiagnostics();
  });
}

module.exports = { registerEnterpriseHandlers };
