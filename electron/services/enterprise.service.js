// Enterprise features entry point (modules, business profiles, roles, automations). Implementation lives in services/enterprise/.
const {
  getModules,
  setModuleEnabled,
  getBusinessProfiles,
  getActiveBusinessProfile,
  setActiveBusinessProfile,
  getAttributeDefinitions,
  getActiveBusinessConfiguration,
  createAttributeDefinition,
  getVariantAttributeValues,
  getAllVariantAttributeValues,
  saveVariantAttributeValues,
} = require('./enterprise/profiles');
const {
  getPermissionCatalog,
  getRoles,
  createRole,
  setRolePermissions,
} = require('./enterprise/roles');
const {
  getAutomationRules,
  createAutomationRule,
  setAutomationRuleEnabled,
  matchesCondition,
  evaluateEventAutomations,
} = require('./enterprise/automations');
const {
  seedEnterpriseDefaults,
} = require('./enterprise/seed');

module.exports = {
  seedEnterpriseDefaults,
  getModules,
  setModuleEnabled,
  getBusinessProfiles,
  getActiveBusinessProfile,
  setActiveBusinessProfile,
  getActiveBusinessConfiguration,
  getAttributeDefinitions,
  createAttributeDefinition,
  getVariantAttributeValues,
  getAllVariantAttributeValues,
  saveVariantAttributeValues,
  getAutomationRules,
  createAutomationRule,
  setAutomationRuleEnabled,
  getPermissionCatalog,
  getRoles,
  createRole,
  setRolePermissions,
  evaluateEventAutomations,
  matchesCondition
};
