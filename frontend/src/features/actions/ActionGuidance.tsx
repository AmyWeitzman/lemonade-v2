import { useId, useState } from 'react';
import { Box, Button, CircularProgress, Collapse, IconButton, Paper, Stack, Tab, Tabs, Typography } from '@mui/material';
import ExpandMoreIcon from '@mui/icons-material/ExpandMore';
import { Link as RouterLink } from 'react-router-dom';

export interface GuidanceItem {
  id: string;
  label: string;
  reason: string;
  to?: string;
  actionNames: string[];
}

interface Props {
  required: GuidanceItem[];
  recommended: GuidanceItem[];
  requiredLoading: boolean;
  requiredError: boolean;
  recommendedLoading: boolean;
  recommendedError: boolean;
  selectedId?: string;
  onSelect: (item: GuidanceItem) => void;
}

export default function ActionGuidance({ required, recommended, requiredLoading, requiredError, recommendedLoading, recommendedError, selectedId, onSelect }: Props) {
  const id = useId();
  const [selectedTab, setSelectedTab] = useState<number | null>(null);
  const [expanded, setExpanded] = useState(true);
  const tab = selectedTab ?? (!requiredLoading && !requiredError && !required.length && recommended.length > 0 ? 1 : 0);
  const items = tab === 0 ? required : recommended;
  const loading = tab === 0 ? requiredLoading : recommendedLoading;
  const error = tab === 0 ? requiredError : recommendedError;

  return (
    <Paper variant="outlined" sx={{ mb: 2, borderRadius: 2, bgcolor: 'rgba(255,255,255,0.8)' }}>
      <Stack direction="row" alignItems="center" sx={{ borderBottom: expanded ? 1 : 0, borderColor: 'divider', pr: 1 }}>
        <Tabs value={tab} onChange={(_, value: number) => { setSelectedTab(value); setExpanded(true); }} aria-label="Action guidance" variant="scrollable"
          sx={{ flex: 1, minWidth: 0, '& .MuiTab-root': { minWidth: 0, px: { xs: 1, sm: 2 } } }}>
          <Tab id={`${id}-tab-0`} aria-controls={`${id}-panel-0`} label={<span>
            {required.length > 0 && <Box component="span" aria-hidden="true" sx={{ fontSize: '1.4em', lineHeight: 1, verticalAlign: 'middle', mr: 0.5 }}>‼️</Box>}
            {`Required Actions${required.length ? ` (${required.length})` : ''}`}
          </span>} />
          <Tab id={`${id}-tab-1`} aria-controls={`${id}-panel-1`} label={<span>
            {recommended.length > 0 && <Box component="span" aria-hidden="true" sx={{ fontSize: '1.4em', lineHeight: 1, verticalAlign: 'middle', mr: 0.5 }}>👀</Box>}
            {`Recommended Actions${recommended.length ? ` (${recommended.length})` : ''}`}
          </span>} />
        </Tabs>
        <IconButton size="small" aria-label={expanded ? 'Collapse action guidance' : 'Expand action guidance'} aria-expanded={expanded}
          aria-controls={`${id}-content`} onClick={() => setExpanded((value) => !value)}>
          <ExpandMoreIcon sx={{ transform: expanded ? 'rotate(180deg)' : 'none' }} />
        </IconButton>
      </Stack>
      <Collapse in={expanded} id={`${id}-content`}>
        {[0, 1].map((index) => (
          <Box key={index} role="tabpanel" id={`${id}-panel-${index}`} aria-labelledby={`${id}-tab-${index}`} hidden={tab !== index} sx={{ p: 1.5 }}>
            {tab === index && (loading ? <CircularProgress size={18} aria-label="Loading actions" /> : error ? (
              <Typography variant="body2" color="error.main">Could not load {tab === 0 ? 'required actions' : 'recommendations'}.</Typography>
            ) : !items.length ? (
              <Typography variant="body2" color="text.secondary">{tab === 0 ? 'No outstanding required actions this year.' : 'No recommendations right now.'}</Typography>
            ) : (
              <Box sx={{ display: 'grid', gridTemplateColumns: { xs: 'minmax(0, 1fr)', md: 'repeat(2, minmax(0, 1fr))' }, gap: 1.25 }}>
                {items.map((item) => (
                  <Stack key={item.id} direction="row" gap={1} alignItems="center" sx={{ minWidth: 0 }}>
                    {item.to ? (
                      <Button size="small" variant="contained" component={RouterLink} to={item.to} sx={{ flexShrink: 0, maxWidth: '55%' }}>
                        {item.label}
                      </Button>
                    ) : <Button size="small" variant="contained" aria-pressed={selectedId === item.id}
                      sx={{ flexShrink: 0, maxWidth: '55%', bgcolor: selectedId === item.id ? 'primary.dark' : 'primary.main',
                        outline: selectedId === item.id ? '2px solid' : undefined, outlineColor: 'primary.dark', outlineOffset: 2 }}
                      onClick={() => onSelect(item)}>{item.label}</Button>}
                    <Typography variant="body2" color="text.secondary" sx={{ minWidth: 0, lineHeight: 1.3 }}>{item.reason}</Typography>
                  </Stack>
                ))}
              </Box>
            ))}
          </Box>
        ))}
      </Collapse>
    </Paper>
  );
}
