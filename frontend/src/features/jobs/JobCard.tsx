/**
 * JobCard — displays a single job with eligibility, salary, raise schedule,
 * time blocks, stress, benefits, skill/trait gains, and apply/quit actions.
 * Requirements: Req 11
 */
import { useState } from 'react';
import {
  Box, Card, CardContent, CardActions, Typography, Chip, Stack,
  Button, Divider, CircularProgress, Collapse, IconButton, Tooltip,
} from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import ExpandLessIcon from '@mui/icons-material/ExpandLess';
import WorkIcon from '@mui/icons-material/Work';
import WorkOffIcon from '@mui/icons-material/WorkOff';
import type { JobItem } from './types';
import { useSetupMode } from '../../contexts/SetupModeContext';
import BookmarkToggle from '../../features/bookmarks/BookmarkToggle';
import { stressColorJob, appTimeChipSx, easeToTimeBlocks } from '../../lib/colorMaps';
import {
  statChipSx, formatKey, StatRow, StatChip,
  IconBadge, IconBadgeGrid, LevelDots,
} from '../../components/cards/cardComponents';

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmtSalary(n: number): string {
  if (n === 0) return 'Variable';
  return '$' + n.toLocaleString(undefined, { maximumFractionDigits: 2 });
}

function formatRaise(schedule: Record<string, unknown>): string {
  const type = schedule.type as string | undefined;
  if (!type) return 'None';
  if (type === 'commission') return 'None';
  const freqMap: Record<string, number> = { S: 3, M: 2, F: 1 };
  const amtMap: Record<string, number> = { S: 3, M: 5, L: 7 };
  const freq = freqMap[type[0]] ?? 2;
  const amt = amtMap[type[1]] ?? 3;
  return `${amt}%/${freq}yrs`;
}

function locationLabel(loc: string): string {
  if (loc === 'city') return '🏙️ City';
  if (loc === 'suburb') return '🏡 Suburb';
  return '🌐 City/Suburb';
}

function reqLevel(value: number): { label: string; color: string; icon: string } {
  if (value <= 33) return { label: 'Low', color: '#4caf50', icon: '▼' };
  if (value <= 66) return { label: 'Medium', color: '#ff9800', icon: '—' };
  return { label: 'High', color: '#f44336', icon: '▲' };
}

function benefitSummary(benefits: Record<string, unknown>): string[] {
  const lines: string[] = [];
  if (benefits.freeGymMembership) lines.push('🏋️ Free gym membership');
  if (benefits.waivesTaxPrepFee) lines.push('📋 Waives tax prep fee');
  if (typeof benefits.shoppingDiscountPct === 'number' && benefits.shoppingDiscountPct > 0) lines.push(`🛒 ${benefits.shoppingDiscountPct}% off shopping`);
  if (typeof benefits.autoMaintenanceDiscountPct === 'number' && benefits.autoMaintenanceDiscountPct > 0) lines.push(`🔧 ${benefits.autoMaintenanceDiscountPct}% off auto maintenance`);
  if (typeof benefits.pestDiscountPct === 'number' && benefits.pestDiscountPct > 0) lines.push(`🐛 ${benefits.pestDiscountPct}% off pest control`);
  if (typeof benefits.plumbingDiscountPct === 'number' && benefits.plumbingDiscountPct > 0) lines.push(`🚿 ${benefits.plumbingDiscountPct}% off plumbing`);
  if (typeof benefits.electricalDiscountPct === 'number' && benefits.electricalDiscountPct > 0) lines.push(`⚡ ${benefits.electricalDiscountPct}% off electrical`);
  if (typeof benefits.housingRepairDiscountPct === 'number' && benefits.housingRepairDiscountPct > 0) lines.push(`🏠 ${benefits.housingRepairDiscountPct}% off housing repairs`);
  if (benefits.travelTickets) {
    const t = benefits.travelTickets as { count: number; discountPct: number };
    lines.push(`✈️ ${t.discountPct}% off ${t.count} travel tickets`);
  }
  if (typeof benefits.baseTips === 'number' && benefits.baseTips > 0) lines.push(`💵 Extra ${fmtSalary(benefits.baseTips)} in tips`);
  if (typeof benefits.incomePerTimeBlock === 'number' && benefits.incomePerTimeBlock > 0) lines.push(`💰 Extra ${fmtSalary(benefits.incomePerTimeBlock)} per time block`);
  if (benefits.canBeSecondJob) lines.push('➕ Can be a second job');
  if (benefits.eveningShift) lines.push('🌙 Evening shift');
  if (benefits.rollsOverYrToYr) lines.push('🔄 PTO rolls over year to year');
  return lines;
}

const SKILL_KEYS = ['math', 'science', 'art', 'music', 'writing', 'analysis', 'homeRepair', 'technology', 'health'];
const TRAIT_KEYS = [
  'bravery', 'perseverance', 'charisma', 'compassion', 'creativity',
  'organization', 'patience', 'caution', 'sociability', 'stressTolerance',
  'goodWithKids', 'physicalAbility', 'communication',
];

// ─── Career Advancement Sub-component ─────────────────────────────────────────

function CareerAdvancement({ salaryTiers, resolvedDegrees, hasDegreeRequirement }: {
  salaryTiers: Record<string, number>;
  resolvedDegrees: Array<{ name: string; type: string }>;
  hasDegreeRequirement: boolean;
}) {
  const [open, setOpen] = useState(false);

  const typeLabel: Record<string, string> = {
    none: 'No Degree', cc: "Associate's", associates: "Associate's",
    bachelors: "Bachelor's", masters: "Master's", phd: 'Doctorate', doctorate: 'Doctorate',
  };
  const typeOrder = ['none', 'cc', 'associates', 'bachelors', 'masters', 'phd', 'doctorate'];

  const namesByType = new Map<string, string[]>();
  for (const d of resolvedDegrees) {
    const t = d.type === 'associates' ? 'cc' : d.type;
    if (!namesByType.has(t)) namesByType.set(t, []);
    const list = namesByType.get(t)!;
    if (!list.includes(d.name)) list.push(d.name);
  }

  const sortedTiers = Object.entries(salaryTiers).sort(([a], [b]) => typeOrder.indexOf(a) - typeOrder.indexOf(b));
  const advancedTiers: [string, number][] = hasDegreeRequirement
    ? sortedTiers.slice(1)
    : sortedTiers.filter(([key]) => key !== 'none');

  if (advancedTiers.length === 0) return null;

  const displayLines: { label: string; salary: number }[] = [];
  for (const [degree, salary] of advancedTiers) {
    const lookupKeys = [degree];
    if (degree === 'phd') lookupKeys.push('doctorate');
    if (degree === 'doctorate') lookupKeys.push('phd');
    if (degree === 'cc') lookupKeys.push('associates');
    if (degree === 'associates') lookupKeys.push('cc');
    let names: string[] = [];
    for (const key of lookupKeys) {
      const found = namesByType.get(key);
      if (found?.length) { names = found; break; }
    }
    const degLabel = typeLabel[degree] ?? degree;
    if (names.length === 0) {
      displayLines.push({ label: degLabel, salary });
    } else {
      for (const name of names) displayLines.push({ label: `${degLabel} in ${name}`, salary });
    }
  }

  if (displayLines.length === 0) return null;

  return (
    <Box sx={{ mt: 0.5 }}>
      <Box sx={{ display: 'flex', alignItems: 'center', cursor: 'pointer' }} onClick={() => setOpen((v) => !v)}>
        <Typography sx={{ fontSize: '0.8rem', color: 'primary.main', fontWeight: 600 }}>Career Advancement</Typography>
        <IconButton size="small" sx={{ p: 0, ml: 0.25 }}>
          {open ? <ExpandLessIcon sx={{ fontSize: 16 }} /> : <ExpandMoreIcon sx={{ fontSize: 16 }} />}
        </IconButton>
      </Box>
      <Collapse in={open}>
        <Stack spacing={0.25} sx={{ mt: 0.5 }}>
          {displayLines.map((line, i) => (
            <Typography key={i} sx={{ fontSize: '0.8rem', color: 'text.secondary' }}>
              {line.label}: {fmtSalary(line.salary)}/yr
            </Typography>
          ))}
        </Stack>
      </Collapse>
    </Box>
  );
}

// ─── Component ────────────────────────────────────────────────────────────────

interface Props {
  job: JobItem;
  onApply: (jobId: string, partTime: boolean, summerOnly?: boolean) => void;
  onQuit: (jobId: string) => void;
  applying: boolean;
  quitting: boolean;
  isBookmarked?: boolean;
  onBookmarkToggle?: (jobId: string) => void;
  bookmarkLoading?: boolean;
}

export default function JobCard({ job, onApply, onQuit, applying, quitting, isBookmarked, onBookmarkToggle, bookmarkLoading }: Props) {
  const { isSetupMode } = useSetupMode();

  const skillGains = Object.entries(job.annualGains).filter(([k]) => SKILL_KEYS.includes(k));
  const traitGains = Object.entries(job.annualGains).filter(([k]) => TRAIT_KEYS.includes(k));
  const benefits = benefitSummary(job.benefits as Record<string, unknown>);
  const reqSkills = (job.requirements.skills ?? {}) as Record<string, unknown>;
  const reqCerts = (job.requirements.certifications ?? []) as string[];
  const hasReqs = Object.keys(reqSkills).length > 0 || reqCerts.length > 0;

  const effectiveEligible = isSetupMode ? true : job.eligible;
  const borderColor = job.alreadyEmployed ? 'info.main' : effectiveEligible ? 'success.main' : 'error.main';

  return (
    <Card
      variant="outlined"
      sx={{
        borderRadius: 2, borderColor, borderWidth: 2,
        bgcolor: job.alreadyEmployed ? 'success.50' : effectiveEligible ? 'background.paper' : 'action.hover',
        opacity: effectiveEligible || job.alreadyEmployed ? 1 : 0.85,
        transition: 'border-color 0.2s, box-shadow 0.2s',
        '&:hover': { boxShadow: 2 },
        position: 'relative', fontSize: '0.9rem',
      }}
    >
      {onBookmarkToggle && (
        <Box sx={{ position: 'absolute', top: 8, right: 8, zIndex: 1 }}>
          <BookmarkToggle itemId={job.id} itemName={job.title} type="job"
            isBookmarked={isBookmarked ?? false} onToggle={(id) => onBookmarkToggle(id)} loading={bookmarkLoading} />
        </Box>
      )}

      <CardContent sx={{ pb: 0, pr: 10, pt: 1.5 }}>
        <Typography variant="subtitle1" fontWeight={700} sx={{ lineHeight: 1.3, fontSize: '1.1rem', mb: 0.75 }}>
          {job.title}
        </Typography>

        {/* 2-column stats grid */}
        <Box sx={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 0.5, mb: 0.75 }}>
          <StatRow label="Starting Salary:"><StatChip label={fmtSalary(job.baseSalary)} /></StatRow>
          <StatRow label="Raises:"><StatChip label={formatRaise(job.raiseSchedule)} /></StatRow>
          <StatRow label="Schedule:">
            <StatChip label={job.timeBlocks === 0 ? 'Variable' : `${job.timeBlocks} time blocks`} />
          </StatRow>
          <StatRow label="Stress:">
            {(() => { const sc = stressColorJob(job.stressLevel); return (
              <Chip label={`${job.stressLevel}%`} size="small" sx={{ ...statChipSx, bgcolor: sc.bg, color: sc.text, fontWeight: 600 }} />
            ); })()}
          </StatRow>
          <StatRow label="Type:">
            <StatChip label={[job.fullTime && 'FT', job.partTime && 'PT', job.seasonal && 'Seasonal'].filter(Boolean).join(' / ')} />
          </StatRow>
          <StatRow label="PTO:">
            <StatChip label={job.ptoTimeBlocks > 0 ? `${job.ptoTimeBlocks} time blocks` : 'None'} />
          </StatRow>
          <StatRow label="Location:"><StatChip label={locationLabel(job.location)} /></StatRow>
          <StatRow label="Pension:"><StatChip label={job.hasPension ? 'Yes' : 'No'} /></StatRow>
        </Box>

        {/* Degree + Avg Application Time */}
        <Box sx={{ display: 'flex', alignItems: 'flex-start', gap: 0.5, mb: 0.5, flexWrap: 'wrap' }}>
          <Typography sx={{ fontSize: '0.8rem', color: 'text.secondary', whiteSpace: 'nowrap', mt: 0.25 }}>Degree:</Typography>
          {(job.degreeDisplayList?.length ?? 0) > 0
            ? job.degreeDisplayList.map((d, i) => <StatChip key={i} label={d} />)
            : <StatChip label="None" />}
        </Box>
        <Box sx={{ display: 'flex', alignItems: 'center', gap: 0.5, mb: 0.75 }}>
          <Typography sx={{ fontSize: '0.8rem', color: 'text.secondary', whiteSpace: 'nowrap' }}>Avg Application Time:</Typography>
          {(() => {
            const tb = easeToTimeBlocks(job.easeOfGetting, job.title);
            return <Chip label={`${tb} time block${tb === 1 ? '' : 's'}`} size="small" sx={appTimeChipSx(job.easeOfGetting, job.title)} />;
          })()}
        </Box>

        {/* Requirements */}
        {hasReqs && (
          <Box sx={{ mb: 0.75 }}>
            <Typography sx={{ fontSize: '0.8rem', color: 'text.secondary', fontWeight: 600, mb: 0.5 }}>Requirements</Typography>
            <IconBadgeGrid>
              {Object.entries(reqSkills).map(([skill, val]) => {
                const numVal = Array.isArray(val) ? (val[0] as number) : (val as number);
                const level = reqLevel(numVal);
                return (
                  <IconBadge
                    key={skill}
                    skillKey={skill}
                    tooltip={`${formatKey(skill)} (${level.label})`}
                    height={52}
                    below={<LevelDots level={level.label} />}
                  />
                );
              })}
              {reqCerts.map((cert) => (
                <Tooltip
                  key={cert}
                  title={<Typography sx={{ fontSize: '0.85rem' }}>{cert === 'CPR' ? 'CPR Certification' : cert}</Typography>}
                  arrow placement="top"
                  slotProps={{ popper: { modifiers: [{ name: 'offset', options: { offset: [0, -6] } }] } }}
                >
                  <Box sx={{ display: 'flex', alignItems: 'center', justifyContent: 'center', width: 44, height: 44, borderRadius: 1.5, border: '2px solid rgba(47,182,211,0.6)', bgcolor: 'transparent', cursor: 'default', userSelect: 'none' }}>
                    <Box sx={{ fontSize: '1.35rem', lineHeight: 1 }}>📜</Box>
                  </Box>
                </Tooltip>
              ))}
            </IconBadgeGrid>
            {((skillGains.length > 0 || traitGains.length > 0) || benefits.length > 0) && <Divider sx={{ mt: 0.75 }} />}
          </Box>
        )}

        {/* Annual Gains */}
        {(skillGains.length > 0 || traitGains.length > 0) && (
          <Box sx={{ mb: 0.75 }}>
            <Typography sx={{ fontSize: '0.8rem', color: 'text.secondary', fontWeight: 600, mb: 0.5 }}>Annual Gains</Typography>
            <IconBadgeGrid>
              {[...skillGains, ...traitGains].map(([key, val]) => (
                <IconBadge key={key} skillKey={key} tooltip={`${formatKey(key)} +${val}%`} />
              ))}
            </IconBadgeGrid>
            {benefits.length > 0 && <Divider sx={{ mt: 0.75 }} />}
          </Box>
        )}

        {/* Perks */}
        {benefits.length > 0 && (
          <Box sx={{ mb: 1 }}>
            <Typography sx={{ fontSize: '0.85rem', color: 'text.secondary', fontWeight: 600, mb: 0.5 }}>Perks</Typography>
            <Stack gap={0.25}>
              {benefits.map((b, i) => (
                <Typography key={i} sx={{ fontSize: '0.9rem', color: 'text.secondary' }}>{b}</Typography>
              ))}
            </Stack>
          </Box>
        )}

        {/* Career Advancement */}
        {job.salaryTiers && Object.keys(job.salaryTiers).length > 0 && (
          <CareerAdvancement
            salaryTiers={job.salaryTiers}
            resolvedDegrees={job.resolvedDegrees}
            hasDegreeRequirement={(job.degreeDisplayList?.length ?? 0) > 0}
          />
        )}
      </CardContent>

      {!isSetupMode && (
        <CardActions sx={{ pt: 0.5, pb: 1, px: 2, justifyContent: 'flex-end', gap: 1 }}>
          {job.alreadyEmployed ? (
            <Button size="small" variant="outlined" color="error"
              startIcon={quitting ? <CircularProgress size={12} /> : <WorkOffIcon sx={{ fontSize: '0.9rem !important' }} />}
              disabled={quitting} onClick={() => onQuit(job.id)} sx={{ fontSize: '0.7rem' }}>
              Quit
            </Button>
          ) : (
            <>
              {job.partTime && job.fullTime && (
                <Button size="small" variant="outlined" color="primary"
                  disabled={!job.eligible || applying}
                  startIcon={applying ? <CircularProgress size={12} /> : undefined}
                   onClick={() => onApply(job.id, true, false)} sx={{ fontSize: '0.7rem' }}>
                  Apply (PT)
                </Button>
              )}
              <Button size="small" variant={job.eligible ? 'contained' : 'outlined'}
                color={job.eligible ? 'primary' : 'inherit'}
                disabled={!job.eligible || applying}
                startIcon={applying ? <CircularProgress size={12} /> : <WorkIcon sx={{ fontSize: '0.9rem !important' }} />}
                  onClick={() => onApply(job.id, !job.fullTime, false)} sx={{ fontSize: '0.7rem' }}>
                 Apply
               </Button>
              {job.seasonal && job.fullTime && <Button size="small" disabled={!job.eligible || applying}
                onClick={() => onApply(job.id, false, true)}>Summer FT</Button>}
              {job.seasonal && job.partTime && <Button size="small" disabled={!job.eligible || applying}
                onClick={() => onApply(job.id, true, true)}>Summer PT</Button>}
            </>
          )}
        </CardActions>
      )}
    </Card>
  );
}
