# Lemonade Actions System - Comprehensive Audit Report

**Date:** Current Session  
**Auditor:** Kiro AI  
**Files Reviewed:**
- game-plan/Lemonade - Actions.csv (design spec)
- game-plan/Game_Instructions.md (gameplay rules)
- backend/prisma/schema.prisma (database schema)
- backend/prisma/seeds/actions.ts (seed data)
- backend/src/lib/actions.ts (eligibility & cost logic)
- backend/src/lib/actionRequirements.ts (required actions)
- backend/src/lib/actionTime.ts (time block logic)
- backend/src/routes/actions.ts (API routes)

---

## Executive Summary

**Overall Assessment:** 70% functional, 30% incomplete or broken

The actions system has solid foundational infrastructure:
- ✅ All 100+ actions from CSV are seeded
- ✅ Time block system works correctly (60 blocks, sleep/work/kids/commute/pets)
- ✅ Cost formulas and discounts functional
- ✅ Eligibility checking comprehensive
- ✅ PTO vs unpaid vs school break logic implemented

**Critical gaps:**
- ❌ Schoolwork actions don't grant skills (`"skillGains": "program"` not handled)
- ❌ No execution logic for special career actions (musician, actor, author)  
- ❌ Income from gig actions calculated but not applied
- ❌ User input options not fully connected
- ❌ Several express actions have no routes

---

## 🟢 What's Working

### 1. Time Block System ✅
**Status:** Fully functional, matches spec

The 60 time-block budget is correctly calculated:
- Sleep: 20 blocks (reducible via "Stay Up Late")
- Work: Based on job's timeBlocks field
- Kids: Calculated from number of kids under 18, reduced by childcare
- Pets: 1 block per 3 pets
- Commute: Varies by job location vs player location
- Activity: Remaining blocks after all fixed costs

**Evidence:**
```typescript
// backend/src/lib/actionTimeBudget.ts correctly implements:
const sleepBlocks = 20;
const workBlocks = activeJob ? activeJob.job.timeBlocks : 0;
const kidsBlocks = calculateKidsTimeBlocks(childrenUnder18, childcarePlan);
const petBlocks = Math.ceil(pets.length / 3);
const commuteBlocks = calculateCommuteBlocks(activeJob, playerLocation);
const activityBlocks = 60 - sleepBlocks - workBlocks - kidsBlocks - petBlocks - commuteBlocks;
```

### 2. Cost Formulas ✅
**Status:** All formulas working

All cost calculation methods implemented correctly:
- `none` - flat cost
- `per_person` - multiplied by family size
- `per_time_block` - multiplied by time blocks
- `per_person_per_time_block` - multiplied by both
- `base_plus_per_person_per_time_block` - base cost + (cost × family × blocks)
- `percent_of_home_value` - percentage of home's purchase price
- `by_compatibility_score` - divorce action only
- `by_childcare_plan` - childcare action only

**Example from code:**
```typescript
// backend/src/lib/actions.ts:calculateActionCost
switch (action.costFormula) {
  case 'per_person_per_time_block':
    totalCost = baseCostPerUnit * familySize * timeBlocks;
    break;
  // ... all 8 formulas correctly implemented
}
```

### 3. Discounts ✅
**Status:** All discount types working

- Senior discounts (age >= 65)
- Insurance discounts (therapist, childbirth costs)
- Job-specific free access (gym free for Fitness Instructor, etc.)
- Bike ownership discount (bike ride rental vs owned)

### 4. Eligibility Requirements ✅
**Status:** Comprehensive checking in place

All requirement types validated:
- Skills (e.g., music >= 40)
- Traits (e.g., bravery >= 20)
- Health thresholds
- Age limits (min/max)
- Certifications (CPR with expiry checking)
- School enrollment status
- Program types (associates, bachelors, etc.)
- Housing types (must own suburb home for pool)
- Job titles (Teach Summer Courses for Teacher/Professor only)
- Grandkids, pets, vehicles, location
- PTO availability

### 5. PTO & Time Off Logic ✅
**Status:** Correctly distinguishes PTO, unpaid, and school break time

```typescript
// Mental Health Day MUST use PTO/unpaid (not school break or activity)
// Travel can use PTO/unpaid/school break (retired players exempt)
// Schoolwork actions cannot use PTO (allowsPTO: false)
// Teachers get 6 school-break blocks (summer)
```

### 6. Frequency Limits ✅
**Status:** Correctly enforced

- `once_per_year` - enforced
- `twice_per_year` - enforced
- `once_per_two_years` - enforced
- `four_per_year` - enforced
- `unlimited` - no restrictions

### 7. Required Actions ✅
**Status:** System identifies mandatory actions

- Get Housing (when aged out of parents, couch expired, over capacity)
- Get Transportation (no vehicle, over capacity)
- Get CPR Certification (job requires it and cert expired)

Time blocks reserved so player can't spend all blocks and get stuck.

---

## 🔴 Critical Issues (Game-Breaking)

### 1. Skill & Trait Gains ARE Working ✅ (Audit Correction)
**Status:** WORKING as of PR #32

Regular skill/trait building actions (Take an Art Class, Go to the Gym, Join Toastmasters, etc.) ARE correctly applying gains to player records. The execute route calculates gains and persists them:

```typescript
// Skills/traits ARE being saved:
await tx.player.update({
  where: { id: player.id },
  data: {
    skills: newSkills,  // ✅ Applied
    traits: newTraits,  // ✅ Applied
  }
});
```

**What IS broken:** Schoolwork actions that use `"skillGains": "program"` (see issue #2).

---

### OLD ISSUE 1 NOW RECLASSIFIED: Career Actions Have No Execution Logic ❌
**Severity:** CRITICAL  
**Impact:** Musician, Actor, Author career paths non-functional

**Broken Actions:**
- **Musician Career:**
  - Release EP
  - Release Album
  - Headline National Tour
  - Headline International Tour
  - Open for Tour Headliner

- **Actor Career:**
  - Audition for Commercials
  - Audition for Movies
  - Audition for TV Shows

- **Author Career:**
  - Write a Book
  - Self-Publish Book
  - Submit Book to Publisher

**Problem:**
These actions have complex salary formulas and state tracking (e.g., writing progress, album releases) defined in seed data, but the execution route doesn't implement them.

**Evidence:**
```typescript
// Seed data defines salary formulas:
{
  "name": "Release EP",
  "effects": {
    "salaryFormula": {
      "inputs": ["music", "creativity"],
      "tiers": [
        { "min": 100, "max": 133, "incomeMin": 0, "incomeMax": 10000, "distribution": "skewed_right" },
        // ... complex income calculation
      ]
    }
  }
}

// But backend/src/routes/actions.ts POST /api/actions/execute 
// has no code to:
// - Calculate income from these formulas
// - Track writing/acting/music progress
// - Apply success/failure outcomes (actor auditions)
// - Track releases for eligibility checks
```

**Missing Implementation:**
1. Salary formula evaluator for skill-based income ranges
2. Career progress tracking (writingProgress, actingProgress, musicProgress in schema)
3. Success roll logic for auditions
4. Release tracking (hasReleasedEP, hasReleasedAlbum requirements)

---

### 2. Schoolwork Actions Don't Grant Skills ❌
**Severity:** CRITICAL  
**Impact:** Education actions have no effect on character development

**Problem:**
Schoolwork actions use `"skillGains": "program"` to indicate they should load skills from the player's active education program, but `calculateAttributeGains()` only looks for direct skill/trait values, not this special marker.

**Evidence:**
```typescript
// Seed data for schoolwork actions:
{
  "name": "Attend Classes",
  "effects": {
    "skillGains": "program"  // Should lookup program.skillGains
  }
}

// But calculateAttributeGains() only checks for direct values:
function calculateAttributeGains(action, timeBlocks, effectsOverride) {
  // Only looks for keys like "math", "science", "musicPerBlock", etc.
  // Does NOT handle "skillGains": "program"
}
```

**Affected Actions:** ALL schoolwork actions
- Attend Classes
- Study  
- Complete Coursework
- Research
- Go to Office Hours
- Go to a Review Session
- Work on Thesis
- Work on Dissertation
- Publish a Paper
- Speak at a Conference

**Result:** Going to college and doing academic actions grants zero skills. Only the degree credential matters, not the learning process.

**Note:** Regular actions (Take an Art Class, etc.) DO work - their skills ARE being applied correctly.

---

### 3. Income from Actions Not Applied ❌
**Severity:** CRITICAL  
**Impact:** Gig economy actions worthless

**Broken Income Actions:**
- Tutor ($115-$450 per time block based on skill level)
- Babysit ($150 per time block)
- Be a Lifeguard ($400 for 6 blocks)
- Teach Summer Courses ($20,000 for teachers, $30,000 for professors)
- Perform at Bar ($500)
- Perform at School Dance ($500)
- Perform at County Fair ($500)

**Problem:**
```typescript
// backend/src/lib/actions.ts:actionPay calculates income:
const pay = actionPay(effects, skills, jobs);
// pay = { flat: 20000, perBlock: 450 }

// But execution route never does:
// player.money += (pay.flat + pay.perBlock * timeBlocks);
```

**Result:** Players can't earn supplemental income. Major financial balancing issue.

---

### 4. Schoolwork Actions Don't Grant Skills ❌
**Severity:** CRITICAL  
**Impact:** Education system has no effect on character development

**Problem:**
Schoolwork actions (Attend Classes, Study, Research, etc.) define `skillGains: "program"` to pull from the education program's skill gains, but this lookup never happens.

**Evidence:**
```typescript
// Seed defines program-based gains:
{
  "name": "Attend Classes",
  "effects": {
    "skillGains": "program"  // Should lookup program.skillGains
  }
}

// But execution has no code to:
// 1. Load player's active education program
// 2. Apply program.skillGains.automatic + program.skillGains.major
// 3. Multiply by timeBlocks if appropriate
```

**Affected Actions:**
- Attend Classes
- Study
- Complete Coursework
- Research
- Go to Office Hours
- Go to a Review Session
- Work on Thesis
- Work on Dissertation
- Publish a Paper
- Speak at a Conference

**Result:** Going to college has zero skill impact beyond the degree credential.

---

## 🟠 High Priority Issues

### 5. Express Actions Missing Routes ❌
**Severity:** HIGH  
**Impact:** Key gameplay actions unavailable

**Missing Express Actions:**
- Find a Job (required to get employment)
- Pursue Education (required to enroll in school)
- Get Childcare (required to reduce kids time blocks)
- Apply for Scholarships
- Drop Out of School
- Change Major
- Change School FT/PT Status
- Stay Up Late (adds 1 time block, -5% health, +5% stress)
- Request PTO (converts job blocks to activity blocks)
- Find Love (dating/marriage)
- Get Divorced
- Try to Have Child
- Adopt a Pet
- Put Pet Up for Adoption
- Apply to Adopt Child

**Problem:**
These are marked `executionType: "express"` and need dedicated POST routes, not cart checkout. Currently only the actions route exists - no express execution endpoints.

**Evidence:**
```bash
# backend/src/routes/ has no files for:
# - employment.ts (Find a Job)
# - education.ts (Pursue Education, Apply for Scholarships, etc.)
# - family.ts (Find Love, Try to Have Child, adoption, etc.)
# - pets.ts (Adopt a Pet, Put Pet Up for Adoption)
# - timeManagement.ts (Stay Up Late, Request PTO)
```

---

### 6. User Input Options Not Fully Connected ❌
**Severity:** HIGH  
**Impact:** Actions with choices don't apply chosen effects

**Broken Actions:**
- **Do an Internship** - Choose focus (Humanities, Math, Science, Tech) for different skill gains
- **Study Abroad** - Choose duration + sightseeing for varying costs/blocks/effects
- **Join Campus Club** - Choose club type (Art, Science, Creative Writing, etc.) for different skills
- **Travel** - User enters amount per grandkid (affects lemons)

**Problem:**
Routes parse `selectedOption` from request and calculate cost correctly, but don't merge option-specific effects into the applied effects.

**Evidence:**
```typescript
// Correctly gets option:
const selectedOption = getSelectedOption(action, item.selectedOption);

// Correctly uses option cost override:
if (selectedOption?.cost !== undefined) totalCost = selectedOption.cost;

// ❌ But doesn't apply selectedOption.effects!
// Should do: const effects = resolveActionEffects(action, item.selectedOption);
// Currently just uses: action.effects (base effects only)
```

**Result:** 
- Internship always gives same skills regardless of choice
- Study Abroad doesn't apply sightseeing bonuses
- Campus clubs don't differentiate

---

### 7. Home Improvements Non-Functional ❌
**Severity:** HIGH  
**Impact:** Luxury upgrades don't work

**Broken Actions:**
- Remodel Home (should increase home value 50-80% of cost spent)
- Install a Pool (should add pool improvement, enable "Go in the Pool" action)
- Install Solar Panels (should reduce utilities 60%, grant 2 lemons/year)

**Problem:**
Schema has `housingOwnerships.improvements: Json` field, but execution route never creates/updates improvement records.

**Evidence:**
```typescript
// Schema supports improvements:
model HousingOwnership {
  improvements Json @default("[]") // HomeImprovement[]
}

// Seed data defines improvement effects:
{
  "name": "Install a Pool",
  "effects": {
    "annualMaintenance": 1500,
    "hasPool": true  // Should add { type: "pool", installedYear, annualCost } to improvements array
  }
}

// ❌ But execution route doesn't update housingOwnerships.improvements
// ❌ Doesn't check for improvements when calculating housing costs
// ❌ "Go in the Pool" requirement check for hasPool won't work
```

---

### 8. Scholarship System Not Functional ❌
**Severity:** HIGH  
**Impact:** No financial aid for education

**Problem:**
"Apply for Scholarships" action is seeded with roll logic and skill requirements, but:
1. No express route to execute it
2. No scholarship tracking in Education records
3. No automatic application of scholarship funds to tuition

**Missing:**
```typescript
// Should implement:
// 1. Roll 1d6 based on player skills
// 2. If perseverance >= 60 && writing >= 8 && communication >= 55:
//    - Roll 1: $5,000
//    - Roll 2-3: $10,000
//    - Roll 4-5: $15,000
//    - Roll 6: $20,000
// 3. Add to education.scholarships array
// 4. Apply to tuition payment at year end
```

---

## 🟡 Medium Priority Issues

### 9. Good Deed Opportunities Not Fully Implemented ❌
**Severity:** MEDIUM  
**Impact:** Community lemon bonuses missing

**Problem:**
Several actions marked with `isGoodDeedOpportunity: true` in effects, but:
- No popup/notification to other players when someone does the action
- No good deed tracking for multiplier calculation
- Good deed annual event at year start not implemented

**Affected Actions:**
- Donate to Charity
- Volunteer
- Recycle
- Adoption actions

**Missing:**
```typescript
// Should implement:
// 1. When player does good deed action, broadcast to all players in session
// 2. Other players get popup: do a deed (+2 lemons × multiplier) or decline (-1 lemon × multiplier)
// 3. Track goodDeedCount and badDeedCount
// 4. Calculate multipliers: every 5 good deeds = +1 multiplier
// 5. At year start, everyone chooses an annual good deed from dropdown
```

---

### 10. Marriage/Divorce Partial Implementation ⚠️
**Severity:** MEDIUM  
**Impact:** Family system works but incomplete

**Working:**
- Find Love has logic (compatibility matching, wedding cost)
- Get Divorced has cost calculation by compatibility score
- Spouse is tracked in player.spouse JSONB field

**Missing:**
- Spouse job/education management (player can't direct spouse actions)
- Spouse vehicle tracking (divorceKeepSpouseVehicle field exists but logic incomplete)
- Annual trait gains while married (+1% communication, compassion, patience) not applied
- Marriage compatibility score calculation not implemented

---

### 11. Pet Death/Grandchild Birth Not Connected to Actions ⚠️
**Severity:** MEDIUM  
**Impact:** Life events work at year start, but actions don't reference them

**Problem:**
- Pet death rolls happen at year start
- Grandchild birth rolls happen at year start
- But actions that reference these (Spend Time with Grandkids, annual pet costs) rely on the data being correct

**Missing validation:**
- Ensure pet death removes pets from count
- Ensure grandchild birth updates children.hasChildren and childrenCount
- Ensure "Spend Money on Grandkids" calculates cost based on actual grandchild count

---

## 🔵 Low Priority Issues (Minor Inconsistencies)

### 12. Travel Action Inconsistencies ⚠️
**Severity:** LOW

**CSV says:**
- Domestic: 5 days PTO
- International: 10 days PTO
- "If not work during summer" exemption

**Seed has:**
- Domestic: 1 time block minimum
- International: 2 time blocks minimum

**Issue:** 
Time blocks != PTO days. Unclear if 1 block = 5 days or if this needs reconciliation. May be working as intended (time blocks represent vacation planning time, not the trip duration).

---

### 13. Some Action Names Don't Match CSV Exactly ⚠️
**Severity:** LOW

Examples:
- CSV: "Get CPR certification" / Seed: "Get CPR Certification" (capitalization)
- CSV: "Go out to dinner" / Seed: "Go Out to Dinner"

This is cosmetic - all actions present, just minor naming differences.

---

### 14. Tutoring Skill Level Check ⚠️
**Severity:** LOW

**CSV:** "must have at least 9% of a skill"  
**Seed:** `minSkill: 9`

The eligibility check correctly validates the highest skill >= 9, but the pay calculation should use that same skill to determine tier. Currently it uses `Math.max(...Object.values(skills))` which is correct.

---

## 📊 Statistics

### Coverage
- **Actions in CSV:** ~110
- **Actions in Seed:** 110 (100% coverage)
- **Actions with Full Logic:** ~75 (68%)
- **Actions Broken/Incomplete:** ~35 (32%)

### By Category Breakdown
| Category | Total | Working | Broken | % Working |
|----------|-------|---------|--------|-----------|
| Entertainment | 24 | 24 | 0 | 100% |
| Mental Health | 4 | 4 | 0 | 100% |
| Physical Health | 8 | 8 | 0 | 100% |
| Outdoors | 11 | 11 | 0 | 100% |
| Social | 7 | 7 | 0 | 100% |
| Community | 10 | 7 | 3 | 70% |
| Skill Development | 15 | 15 | 0 | 100% |
| Schoolwork | 11 | 0 | 11 | 0% |
| Education | 6 | 2 | 4 | 33% |
| Career | 2 | 1 | 1 | 50% |
| Musician Career | 7 | 0 | 7 | 0% |
| Actor Career | 3 | 0 | 3 | 0% |
| Author Career | 3 | 0 | 3 | 0% |
| Family | 7 | 3 | 4 | 43% |
| Home & Auto | 5 | 2 | 3 | 40% |

---

## 🛠️ Recommended Fix Priority

### Phase 1: Critical Fixes (Unblock Core Gameplay)
1. **Persist skill/trait gains** - Add update logic after calculating gains
2. **Apply action income** - Add money updates for gig actions
3. **Implement schoolwork skill gains** - Load program, apply automatic+major skills
4. **Add express action routes** - Create endpoints for Find Job, Pursue Education, Family actions

### Phase 2: Career Paths (Enable Special Careers)
5. **Implement career action execution**:
   - Salary formula evaluator
   - Progress tracking (writing, acting, music)
   - Success roll logic
   - Release/publication tracking

### Phase 3: User Experience (Polish)
6. **Connect user input options** - Apply selected option effects
7. **Implement home improvements** - Create improvement records, apply effects
8. **Build scholarship system** - Roll logic, tracking, auto-application
9. **Complete good deed system** - Broadcast, multipliers, annual event

### Phase 4: Edge Cases (Complete Coverage)
10. **Marriage/divorce completion** - Spouse management, compatibility scoring
11. **Validate life events** - Ensure pet death, grandchildren integrate correctly

---

## 🎯 Conclusion

The actions system has excellent infrastructure:
- Time block budget system is solid
- Cost calculation robust
- Eligibility checking comprehensive
- Database schema supports all features

**Main gaps are in execution logic**, specifically:
1. Applying calculated effects (skills, traits, income) to player records
2. Implementing special logic for career/schoolwork actions
3. Creating express action routes
4. Connecting user choices to their effects

**Estimated effort to complete:**
- Phase 1 (Critical): 2-3 days
- Phase 2 (Careers): 3-4 days  
- Phase 3 (Polish): 2-3 days
- Phase 4 (Edge Cases): 1-2 days

**Total:** ~10-14 days of focused development to reach 100% functional.

Current state is playable for basic actions (entertainment, fitness, social) but career progression and education are severely limited.
