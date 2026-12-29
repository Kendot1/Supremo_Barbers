/**
 * Direct Supabase Notification Service
 * Sends notifications directly to Supabase database, bypassing the local backend
 * This ensures notifications are always saved to the database even in local mode
 */

import { supabase } from '../utils/supabase/client';

export interface DirectNotificationData {
  user_id: string;
  user_role: 'customer' | 'barber' | 'admin';
  type: string;
  title: string;
  message: string;
  related_id?: string;
  related_type?: string;
  action_url?: string;
  action_label?: string;
  is_read?: boolean;
  actor_id?: string; // The ID of the user who performed the action, so they aren't notified of their own action
}

/**
 * Get all admin user IDs from database
 */
export async function getAllAdminIds(isCurrent?: () => boolean): Promise<string[]> {
  if (isCurrent && !isCurrent()) return [];
  try {
    const { data, error } = await supabase
      .from('users')
      .select('id')
      .eq('role', 'admin');

    if (isCurrent && !isCurrent()) return [];
    if (error) {
      console.error('❌ Failed to fetch admin users:', error);
      return [];
    }

    const adminIds = data?.map((user: any) => user.id) || [];
   
    return adminIds;
  } catch (error) {
    if (isCurrent && !isCurrent()) return [];
    console.error('❌ Error fetching admin users:', error);
    return [];
  }
}

/**
 * Create a notification directly in Supabase database
 * If user_id is 'admin', sends notification to ALL admin users
 */
export async function createDirectNotification(
  notificationData: DirectNotificationData,
  isCurrent?: () => boolean
): Promise<any> {
  if (isCurrent && !isCurrent()) return null;
  try {
   

    // If sending to 'admin', get all admin user IDs
    let targetUserIds: string[] = [];
    if (notificationData.user_id === 'admin') {
     
      const adminIds = await getAllAdminIds(isCurrent);
      if (isCurrent && !isCurrent()) return null;
      // Ensure unique IDs to prevent duplicate notifications
      targetUserIds = Array.from(new Set(adminIds));
      
      if (targetUserIds.length === 0) {
        console.warn('⚠️ DIRECT SUPABASE: No admin users found!');
        return null;
      }
    
    } else {
      targetUserIds = [notificationData.user_id];
    }

    // Filter out the actor who performed the action
    if (notificationData.actor_id) {
      targetUserIds = targetUserIds.filter(id => id !== notificationData.actor_id);
      
      if (targetUserIds.length === 0) {
        return null;
      }
    }

    // Create notification for each target user
    const notifications = targetUserIds.map((userId) => ({
      user_id: userId,
      user_role: notificationData.user_role,
      type: notificationData.type,
      title: notificationData.title,
      message: notificationData.message,
      related_id: notificationData.related_id || null,
      related_type: notificationData.related_type || null,
      action_url: notificationData.action_url || null,
      action_label: notificationData.action_label || null,
      is_read: notificationData.is_read || false,
      created_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
    }));

    // Insert all notifications in one batch without .select() because RLS may block SELECT for anon users
    if (isCurrent && !isCurrent()) return null;
    const { error } = await supabase
      .from('notifications')
      .insert(notifications);

    if (isCurrent && !isCurrent()) return null;
    if (error) {
      console.error('❌ DIRECT SUPABASE: Error creating notification:', error);
      throw error;
    }

   

    return true;
  } catch (error: any) {
    if (isCurrent && !isCurrent()) return null;
    console.error('❌ DIRECT SUPABASE: Failed to create notification:', error);
    console.error('❌ DIRECT SUPABASE: Error details:', {
      message: error?.message,
      code: error?.code,
      details: error?.details,
      hint: error?.hint,
    });
    throw error;
  }
}

/**
 * Compatibility helper for authenticated unverified client reports
 */
export async function createDirectAuditLog(auditData: {
  user_id: string;
  user_role: 'customer' | 'barber' | 'admin' | 'system';
  user_name?: string;
  user_email?: string;
  action: string;
  entity_type?: string;
  entity_id?: string;
  description: string;
  status: 'success' | 'error' | 'warning';
  metadata?: Record<string, any>;
  ip_address?: string;
  user_agent?: string;
}): Promise<any> {
  // Legacy helper can no longer insert rows through the browser data API.
  // Only the authenticated server's unverified report path is permitted.
  const { default: API } = await import('./api.service');
  await API.auditLogs.create({ action: auditData.action, entityType: auditData.entity_type });
  return true;
}

/**
 * Test Supabase connection
 */
export async function testSupabaseConnection(): Promise<boolean> {
  try {
 
    
    // Try to query the notifications table
    const { data, error } = await supabase
      .from('notifications')
      .select('count')
      .limit(1);
    
    if (error) {
      console.error('❌ Supabase connection test FAILED:', error);
      console.error('❌ Error code:', error.code);
      console.error('❌ Error message:', error.message);
      console.error('❌ Error details:', error.details);
      return false;
    }
    
   
    return true;
  } catch (error: any) {
    console.error('❌ Supabase connection test ERROR:', error);
    return false;
  }
}
