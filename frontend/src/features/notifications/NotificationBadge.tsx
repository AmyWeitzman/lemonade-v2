/**
 * NotificationBadge — persistent notification count for the navbar.
 * Shows a bell icon with a badge count of undismissed persistent notifications.
 */
import { useState } from 'react';
import { useSelector, useDispatch } from 'react-redux';
import { useQueryClient } from '@tanstack/react-query';
import {
  Badge,
  IconButton,
  Popover,
  List,
  ListItem,
  ListItemText,
  ListItemSecondaryAction,
  Typography,
  Box,
  Chip,
  Tooltip,
} from '@mui/material';
import NotificationsIcon from '@mui/icons-material/Notifications';
import CloseIcon from '@mui/icons-material/Close';
import type { RootState, AppDispatch } from '../../store';
import { dismissNotification, type Notification } from './notificationsSlice';
import api from '../../lib/api';
import { useGoodDeedStatus } from '../game/GoodDeeds';

const typeColors: Record<string, 'default' | 'primary' | 'secondary' | 'error' | 'info' | 'success' | 'warning'> = {
  info: 'info',
  warning: 'warning',
  success: 'success',
  error: 'error',
};

interface NotificationBadgeProps {
  tooltipTitle?: string;
}

export default function NotificationBadge({ tooltipTitle = 'Notifications' }: NotificationBadgeProps) {
  const dispatch = useDispatch<AppDispatch>();
  const client = useQueryClient();
  const { playerId, gameSessionId } = useSelector((state: RootState) => state.auth);
  const savedNotifications = useSelector((state: RootState) => state.notifications.items);
  const { data } = useGoodDeedStatus(gameSessionId, playerId);
  const notifications: Notification[] = [
    ...(data?.actionReminders ?? []).map((reminder): Notification => ({
      ...reminder, id: `action-reminder:${reminder.title}`, playerId: playerId ?? '', category: 'year',
      type: 'warning', persistent: true, dismissible: false,
    })),
    ...savedNotifications,
  ];
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);

  const persistentCount = notifications.filter((n) => n.persistent).length;

  const handleDismiss = async (id: string) => {
    try {
      await api.post(`/notifications/${id}/dismiss`);
      dispatch(dismissNotification(id));
      void client.invalidateQueries({ queryKey: ['notifications', playerId] });
    } catch {
      // best-effort
    }
  };

  return (
    <>
      <Tooltip title={tooltipTitle}>
        <IconButton
          color="inherit"
          onClick={(e) => setAnchor(e.currentTarget)}
          aria-label="open notifications"
        >
          <Badge badgeContent={persistentCount} color="error" max={99}>
            <NotificationsIcon />
          </Badge>
        </IconButton>
      </Tooltip>

      <Popover
        open={Boolean(anchor)}
        anchorEl={anchor}
        onClose={() => setAnchor(null)}
        anchorOrigin={{ vertical: 'bottom', horizontal: 'right' }}
        transformOrigin={{ vertical: 'top', horizontal: 'right' }}
        PaperProps={{ sx: { width: 360, maxHeight: 480 } }}
      >
        <Box sx={{ px: 2, py: 1.5, borderBottom: 1, borderColor: 'divider' }}>
          <Typography variant="subtitle1" fontWeight={600}>
            Notifications
          </Typography>
        </Box>

        {notifications.length === 0 ? (
          <Box sx={{ p: 3, textAlign: 'center' }}>
            <Typography variant="body2" color="text.secondary">
              No notifications
            </Typography>
          </Box>
        ) : (
          <List dense disablePadding sx={{ overflowY: 'auto', maxHeight: 400 }}>
            {notifications.map((n) => (
              <ListItem
                key={n.id}
                divider
                alignItems="flex-start"
                sx={{ pr: 6 }}
              >
                <ListItemText
                  primary={
                    <Box sx={{ display: 'flex', alignItems: 'center', gap: 1, flexWrap: 'wrap' }}>
                      <Typography variant="body2" fontWeight={600}>
                        {n.title}
                      </Typography>
                      <Chip
                        label={n.type}
                        size="small"
                        color={typeColors[n.type] ?? 'default'}
                        sx={{ height: 18, fontSize: 10 }}
                      />
                      {n.actionRequired && (
                        <Chip
                          label="Action Required"
                          size="small"
                          color="error"
                          variant="outlined"
                          sx={{ height: 18, fontSize: 10 }}
                        />
                      )}
                    </Box>
                  }
                  secondary={
                    <Typography variant="caption" color="text.secondary">
                      {n.message}
                    </Typography>
                  }
                />
                {n.dismissible !== false && <ListItemSecondaryAction>
                  <IconButton
                    edge="end"
                    size="small"
                    onClick={() => handleDismiss(n.id)}
                    aria-label="dismiss notification"
                  >
                    <CloseIcon fontSize="small" />
                  </IconButton>
                </ListItemSecondaryAction>}
              </ListItem>
            ))}
          </List>
        )}
      </Popover>
    </>
  );
}
