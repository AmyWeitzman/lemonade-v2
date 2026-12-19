-- Normalize prices already inflated by the old fractional-dollar rules.
UPDATE "housing" SET
    "rentPerYear" = ROUND("rentPerYear"), "purchasePrice" = ROUND("purchasePrice"),
    "utilitiesBase" = ROUND("utilitiesBase"), "utilitiesPerPerson" = ROUND("utilitiesPerPerson"),
    "insurancePerYear" = ROUND("insurancePerYear");

UPDATE "vehicles" SET
    "purchasePrice" = ROUND("purchasePrice"), "annualCost" = ROUND("annualCost"),
    "insuranceBase" = ROUND("insuranceBase"), "gasPerYear" = ROUND("gasPerYear"),
    "maintenanceBase" = ROUND("maintenanceBase");

UPDATE "education_programs" SET
    "tuitionFullTime" = ROUND("tuitionFullTime"), "tuitionPartTime" = ROUND("tuitionPartTime");

UPDATE "actions" SET "cost" = ROUND("cost"), "baseCost" = ROUND("baseCost");
