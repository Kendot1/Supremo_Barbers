import { useState, useEffect, useRef } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Textarea } from '../../components/ui/textarea';
import { Avatar, AvatarFallback, AvatarImage } from '../../components/ui/avatar';
import { User, Mail, Phone, Save, Calendar, Star, Scissors, Clock, Loader2, AlertTriangle, Camera, Upload } from 'lucide-react';
import { FaPesoSign } from 'react-icons/fa6';
import { toast } from 'sonner@2.0.3';
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '../../components/ui/alert-dialog';
import type { User as UserType, Appointment } from '../../types/domain';
import API from '../../services/api.service';
import { normalizeR2Url } from '../../utils/avatarUrl';
import {
  logProfileUpdate,
  logPasswordChange,
  logAvatarUpload
} from '../../services/audit-notification.service';
import { PasswordInput, ConfirmPasswordInput } from '../../components/ui/PasswordInput';
import { validatePassword } from '@/utils/passwordValidator';
import { setStoredUser, getAuthSession, captureStoredAuthRequestFence } from '../../utils/authStorage';

type ProfileSaveFields = { name: string; phone: string; bio: string };

interface BarberProfileProps {
  user: UserType;
  appointments: Appointment[];
  onUserUpdate?: (updatedUser: UserType) => void;
}

export function BarberProfile({ user, appointments, onUserUpdate }: BarberProfileProps) {
  const [profile, setProfile] = useState({
    name: user.name,
    email: user.email,
    phone: user.phone || '',
    avatarUrl: user.avatarUrl || '',
    bio: user.bio || '',
  });
  const [loading, setLoading] = useState(false);
  const profileSaveAttempt = useRef<object | null>(null);
  const profilePropsRef = useRef(user);
  const acknowledgedProfile = useRef<{
    userId: string; email: string; ownsStorage: () => boolean;
    from: ProfileSaveFields; prior: ProfileSaveFields; value: ProfileSaveFields;
  } | null>(null);
  useEffect(() => () => {
    profileSaveAttempt.current = null;
    acknowledgedProfile.current = null;
  }, []);
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [isUploadingAvatar, setIsUploadingAvatar] = useState(false);
  const [showProfileConfirm, setShowProfileConfirm] = useState(false);
  const [showPasswordConfirm, setShowPasswordConfirm] = useState(false);

  const [passwordData, setPasswordData] = useState({
    currentPassword: '',
    newPassword: '',
    confirmPassword: '',
  });

  // Email change state
  const [emailData, setEmailData] = useState({
    newEmail: '',
    password: '',
  });
  const [emailLoading, setEmailLoading] = useState(false);
  const [showEmailConfirm, setShowEmailConfirm] = useState(false);

  // Parent profile refresh is asynchronous. A known pre-save echo must not
  // erase acknowledged values (or a new local draft) while the refresh settles.
  useEffect(() => {
    profilePropsRef.current = user;
    const baseline = acknowledgedProfile.current;
    const incoming = { name: user.name, phone: user.phone || '', bio: user.bio || '' };
    const same = (a: ProfileSaveFields, b: ProfileSaveFields) =>
      a.name === b.name && a.phone === b.phone && a.bio === b.bio;
    const currentBaseline = baseline && baseline.userId === user.id && baseline.email === user.email &&
      user.role === 'barber' && baseline.ownsStorage();
    if (currentBaseline && (same(incoming, baseline.from) || same(incoming, baseline.prior) ||
        same(incoming, baseline.value))) {
      setProfile(prev => ({ ...prev, email: user.email, avatarUrl: user.avatarUrl || '' }));
      return;
    }
    acknowledgedProfile.current = null;
    setProfile(prev => ({
      ...prev, ...incoming, email: user.email, avatarUrl: user.avatarUrl || '',
    }));
    if (currentBaseline) toast.info('Profile refreshed with different details. Review them before saving again.');
  }, [user]);

  // Calculate barber statistics
  const barberAppointments = appointments.filter(apt => apt.barber === user.name);
  const completedAppointments = barberAppointments.filter(apt => apt.status === 'completed');
  const totalEarnings = completedAppointments.reduce((sum, apt) => sum + apt.price, 0);
  const avgRating = completedAppointments.length >= 10 ? '4.8' : completedAppointments.length > 0 ? '5.0' : 'N/A';

  const handleSaveProfile = async () => {
    setShowProfileConfirm(false);
    if (profileSaveAttempt.current !== null) return;
    const stored = getAuthSession<UserType>();
    if (user.role !== 'barber' || !stored.token || stored.user?.id !== user.id ||
        stored.user?.role !== 'barber' || stored.user.isActive === false) {
      toast.error('Your profile session is unavailable. Sign in again before saving.');
      return;
    }
    const ownsStorage = captureStoredAuthRequestFence(stored.token);
    if (!ownsStorage()) return;
    const payload = { name: profile.name.trim(), phone: profile.phone.trim(), bio: profile.bio.trim() };
    if (!payload.name) {
      toast.error('Full name is required.');
      return;
    }
    const from = { name: user.name, phone: user.phone || '', bio: user.bio || '' };
    const same = (a: ProfileSaveFields, b: ProfileSaveFields) =>
      a.name === b.name && a.phone === b.phone && a.bio === b.bio;
    const baseline = acknowledgedProfile.current;
    let prior = from;
    if (baseline) {
      const sameOwner = baseline.userId === user.id && baseline.email === user.email && baseline.ownsStorage();
      if (!sameOwner || !(same(from, baseline.from) || same(from, baseline.prior) || same(from, baseline.value))) {
        // A new scope or conflicting refresh needs explicit review, not an old
        // acknowledged draft sent against a different baseline.
        acknowledgedProfile.current = null;
        setProfile(prev => ({ ...prev, ...from }));
        toast.info('Profile changed. Review the current details before saving again.');
        return;
      }
      prior = baseline.value;
    }
    const changes = (['name', 'phone', 'bio'] as const).filter(key => payload[key] !== prior[key]);
    if (!changes.length) {
      toast.info('No profile changes to save.');
      return;
    }
    const attempt = {};
    profileSaveAttempt.current = attempt;
    const owns = () => profileSaveAttempt.current === attempt && ownsStorage();
    setLoading(true);
    try {
      const response = await API.users.updateOwnBarberProfile(user.id, payload);
      if (!owns()) return;
      const envelope = response as { success?: unknown; data?: unknown; error?: unknown; code?: unknown } | null;
      const saved = envelope?.data as Record<string, unknown> | null | undefined;
      if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) ||
          envelope.success !== true || 'error' in envelope || 'code' in envelope ||
          !saved || typeof saved !== 'object' || Array.isArray(saved) ||
          saved.id !== user.id || saved.role !== 'barber' || saved.isActive !== true ||
          saved.email !== user.email || saved.name !== payload.name || saved.phone !== payload.phone ||
          (saved.bio !== payload.bio && !(payload.bio === '' && saved.bio === null))) {
        throw new Error('Profile update could not be confirmed');
      }
      // This ack confirms these account fields only, not the public listing or audit receipt.
      const latest = profilePropsRef.current;
      if (latest.id !== user.id || latest.role !== 'barber' || latest.email !== user.email || latest.isActive === false) return;
      const latestFields = { name: latest.name, phone: latest.phone || '', bio: latest.bio || '' };
      if (same(latestFields, from) || same(latestFields, prior) || same(latestFields, payload)) {
        acknowledgedProfile.current = { userId: user.id, email: user.email, ownsStorage, from, prior, value: payload };
        setProfile(prev => ({ ...prev, ...payload }));
        toast.success('Profile changes saved.');
      } else {
        // The write was acknowledged but a conflicting authoritative prop
        // arrived while it was pending. Preserve that prop; require review.
        acknowledgedProfile.current = null;
        setProfile(prev => ({ ...prev, ...latestFields }));
        toast.info('Save acknowledged, but profile details also changed. Review the current profile.');
      }
      try { onUserUpdate?.(user); } catch { /* refresh is separate from the acknowledged write */ }
      if (owns()) {
        void logProfileUpdate(user.id, 'barber', payload.name, user.email, changes).catch(() => {});
      }
    } catch {
      if (owns()) toast.error('Profile changes could not be confirmed. Refresh your profile before trying again.');
    } finally {
      if (profileSaveAttempt.current === attempt) {
        const current = owns();
        profileSaveAttempt.current = null;
        if (current) setLoading(false);
      }
    }
  };

  const handleChangePassword = async () => {
    if (!passwordData.currentPassword || !passwordData.newPassword || !passwordData.confirmPassword) {
      toast.error('Please fill in all password fields');
      return;
    }
    if (passwordData.newPassword !== passwordData.confirmPassword) {
      toast.error('New passwords do not match');
      return;
    }

    // Comprehensive password validation
    const passwordValidation = validatePassword(passwordData.newPassword, user.name);
    if (!passwordValidation.isValid) {
      toast.error('Password does not meet security requirements', {
        description: passwordValidation.issues[0] || 'Please create a stronger password'
      });
      return;
    }

    setShowPasswordConfirm(false);
    setPasswordLoading(true);
    try {


      // WORKAROUND: First verify the user exists in the database

      try {
        const userInDb = await API.users.getById(user.id);

      } catch (verifyError: any) {
        console.error('❌ User not found in database:', verifyError);
        toast.error('Account verification failed', {
          description: 'Your user account was not found in the database. Please log out and log back in, or contact support.'
        });
        setPasswordLoading(false);
        return;
      }

      // Call API to change password
      const result = await API.users.changePassword(user.id, {
        currentPassword: passwordData.currentPassword,
        newPassword: passwordData.newPassword,
      });



      // Log password change to audit logs
      await logPasswordChange(
        user.id,
        user.role as 'barber',
        user.name,
        user.email,
        false
      );

      toast.success('Password changed successfully!', {
        description: 'Your new password is now active.'
      });
      setPasswordData({ currentPassword: '', newPassword: '', confirmPassword: '' });
    } catch (error: any) {
      console.error('❌ Error changing password:', error);

      // Better error message handling
      let errorMsg = 'Please check your current password and try again.';
      if (error.message) {
        if (error.message.includes('Current password is incorrect')) {
          errorMsg = 'Current password is incorrect. Please try again.';
        } else if (error.message.includes('User not found')) {
          errorMsg = 'Your account was not found in the database. Please try logging out and back in.';
        } else {
          errorMsg = error.message;
        }
      }

      toast.error('Failed to change password', {
        description: errorMsg
      });
    } finally {
      setPasswordLoading(false);
    }
  };

  const handleChangeEmail = async () => {
    if (!emailData.newEmail || !emailData.password) {
      toast.error('Please fill in all fields');
      return;
    }

    // Validate email format
    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(emailData.newEmail)) {
      toast.error('Invalid email format');
      return;
    }

    if (emailData.newEmail.toLowerCase() === user.email.toLowerCase()) {
      toast.error('New email must be different from current email');
      return;
    }

    setShowEmailConfirm(false);
    setEmailLoading(true);
    try {
      // Call API to change email
      const result = await API.users.changeEmail(user.id, {
        newEmail: emailData.newEmail,
        password: emailData.password,
      });

      // Log email change to audit logs
      await logProfileUpdate(
        user.id,
        user.role as 'barber',
        user.name,
        user.email,
        ['email'],
      );

      toast.success('Email changed successfully!', {
        description: `Your new email is ${result.newEmail}`,
      });

      // Update user in parent component
      if (onUserUpdate) {
        onUserUpdate({
          ...user,
          email: result.newEmail,
        });
      }

      // Clear email change form
      setEmailData({
        newEmail: '',
        password: '',
      });

      // Update profile display
      setProfile({
        ...profile,
        email: result.newEmail,
      });
    } catch (error: any) {
      console.error('Error changing email:', error);
      toast.error('Failed to change email', {
        description:
          error.message ||
          'Please check your password and try again.',
      });
    } finally {
      setEmailLoading(false);
    }
  };

  const getInitials = (name: string) => {
    return name
      .split(' ')
      .map(n => n[0])
      .join('')
      .toUpperCase();
  };

  const handleAvatarUpload = async (event: React.ChangeEvent<HTMLInputElement>) => {
    const file = event.target.files?.[0];
    if (!file) return;

    // Validate file type
    if (!file.type.startsWith('image/')) {
      toast.error('Please upload an image file');
      return;
    }

    // Validate file size (max 5MB)
    if (file.size > 5 * 1024 * 1024) {
      toast.error('Image file size must be less than 5MB');
      return;
    }

    // Upload to Cloudflare R2 immediately
    try {
      setIsUploadingAvatar(true);
      toast.loading('Uploading avatar to Cloudflare R2...', { id: 'avatar-upload' });

      const uploadFormData = new FormData();
      uploadFormData.append('file', file);
      uploadFormData.append('type', 'avatar'); // Specify upload type for proper folder organization


      const response = await API.uploadImage(uploadFormData);


      // Validate response
      if (!response || !response.url) {
        console.error('❌ Invalid response from upload API:', response);
        throw new Error('Upload failed: No URL returned from server');
      }


      // Set the R2 URL in profile data
      setProfile({ ...profile, avatarUrl: response.url });


      const updatedUser = await API.users.update(user.id, { avatarUrl: response.url });


      // Keep the active session profile in sync.
      setStoredUser({ ...user, avatarUrl: response.url });

      // Update parent component's user state
      if (onUserUpdate) {

        onUserUpdate({ ...user, avatarUrl: response.url });
      }

      // Log avatar upload to audit logs
      await logAvatarUpload(
        user.id,
        user.role as 'barber',
        user.name,
        user.email,
        response.url
      );

      toast.success('Avatar uploaded successfully!', { id: 'avatar-upload' });
    } catch (error) {
      console.error('❌ Avatar upload error:', error);
      toast.error('Failed to upload avatar', { id: 'avatar-upload' });

      // Clear the file input on error
      if (event.target) {
        event.target.value = '';
      }
    } finally {
      setIsUploadingAvatar(false);
    }
  };

  const handleUploadClick = () => {
    document.getElementById('avatar-upload-input')?.click();
  };

  return (
    <div className="space-y-6 max-w-5xl">
      {/* Header */}
      <div className="mb-6">
        <h1 className="text-[#5C4A3A] mb-2">Barber Profile</h1>
        <p className="text-[#87765E]">Manage your professional information and account settings</p>
      </div>

      {/* Professional Statistics */}
      <div className="grid grid-cols-1 md:grid-cols-4 gap-4">
        <Card className="border-[#E8DCC8]">
          <CardContent className="pt-6">
            <div className="flex items-center gap-3 mb-2">
              <Calendar className="w-5 h-5 text-[#DB9D47]" />
              <p className="text-sm text-[#87765E]">Total Bookings</p>
            </div>
            <p className="text-2xl text-[#5C4A3A]">{barberAppointments.length}</p>
          </CardContent>
        </Card>
        <Card className="border-[#E8DCC8]">
          <CardContent className="pt-6">
            <div className="flex items-center gap-3 mb-2">
              <Scissors className="w-5 h-5 text-[#94A670]" />
              <p className="text-sm text-[#87765E]">Completed</p>
            </div>
            <p className="text-2xl text-[#5C4A3A]">{completedAppointments.length}</p>
          </CardContent>
        </Card>
        <Card className="border-[#E8DCC8]">
          <CardContent className="pt-6">
            <div className="flex items-center gap-3 mb-2">
              <FaPesoSign className="w-5 h-5 text-[#D98555]" />
              <p className="text-sm text-[#87765E]">Total Earnings</p>
            </div>
            <p className="text-2xl text-[#5C4A3A]">₱{totalEarnings.toLocaleString()}</p>
          </CardContent>
        </Card>
        <Card className="border-[#E8DCC8]">
          <CardContent className="pt-6">
            <div className="flex items-center gap-3 mb-2">
              <Star className="w-5 h-5 text-[#B89968]" />
              <p className="text-sm text-[#87765E]">Avg Rating</p>
            </div>
            <p className="text-2xl text-[#5C4A3A]">{avgRating}</p>
          </CardContent>
        </Card>
      </div>

      {/* Profile Information */}
      <Card className="border-[#E8DCC8]">
        <CardHeader>
          <CardTitle className="text-[#5C4A3A]">Profile Information</CardTitle>
          <CardDescription className="text-[#87765E]">Update your personal and professional details</CardDescription>
        </CardHeader>
        <CardContent className="space-y-6">
          <div className="flex items-center gap-4">
            <div className="relative">
              <Avatar className="w-20 h-20 bg-[#DB9D47] text-white">
                <AvatarImage src={normalizeR2Url(profile.avatarUrl || user.avatarUrl || '')} alt={profile.name} />
                <AvatarFallback className="text-2xl bg-[#DB9D47] text-white">{getInitials(profile.name)}</AvatarFallback>
              </Avatar>
              <button
                onClick={handleUploadClick}
                disabled={isUploadingAvatar}
                className="absolute bottom-0 right-0 bg-[#DB9D47] hover:bg-[#C88B3A] text-white rounded-full p-1.5 shadow-lg transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
                title="Change profile picture"
              >
                {isUploadingAvatar ? (
                  <Loader2 className="w-4 h-4 animate-spin" />
                ) : (
                  <Camera className="w-4 h-4" />
                )}
              </button>
              <input
                id="avatar-upload-input"
                type="file"
                accept="image/*"
                onChange={handleAvatarUpload}
                className="hidden"
              />
            </div>
            <div>
              <h3 className="text-[#5C4A3A]">{profile.name}</h3>
              <p className="text-sm text-[#87765E]">{profile.email}</p>
              <span className="text-xs text-[#87765E] mt-2 block">Barber since {new Date(user.createdAt || Date.now()).toLocaleDateString()}</span>
            </div>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="name" className="text-[#5C4A3A]">Full Name</Label>
              <div className="relative">
                <User className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-[#87765E]" />
                <Input
                  id="name"
                  value={profile.name}
                  onChange={(e) => setProfile({ ...profile, name: e.target.value })}
                  disabled={loading}
                  className="pl-9 border-[#E8DCC8] focus:border-[#DB9D47] focus:ring-[#DB9D47]"
                />
              </div>
            </div>

            <div className="space-y-2">
              <Label htmlFor="phone" className="text-[#5C4A3A]">Phone Number</Label>
              <div className="relative">
                <Phone className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-[#87765E]" />
                <Input
                  id="phone"
                  type="tel"
                  value={profile.phone}
                  onChange={(e) => setProfile({ ...profile, phone: e.target.value })}
                  disabled={loading}
                  placeholder="09XXXXXXXXX"
                  className="pl-9 border-[#E8DCC8] focus:border-[#DB9D47] focus:ring-[#DB9D47]"
                />
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="email" className="text-[#5C4A3A]">Email Address</Label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-[#87765E]" />
              <Input
                id="email"
                type="email"
                value={profile.email}
                readOnly
                className="pl-9 border-[#E8DCC8] focus:border-[#DB9D47] focus:ring-[#DB9D47]"
              />
            </div>
            <p className="text-xs text-[#87765E]">Use Change Email below to update this address.</p>
          </div>

          <div className="space-y-2">
            <Label htmlFor="bio" className="text-[#5C4A3A]">Professional Bio</Label>
            <Textarea
              id="bio"
              value={profile.bio}
              onChange={(e) => setProfile({ ...profile, bio: e.target.value })}
              disabled={loading}
              placeholder="Tell customers about your experience and expertise..."
              rows={4}
              className="border-[#E8DCC8] focus:border-[#DB9D47] focus:ring-[#DB9D47]"
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="specialties" className="text-[#5C4A3A]">Specialties</Label>
            <Input
              id="specialties"
              value=""
              readOnly
              placeholder="Specialties editing is not available"
              className="border-[#E8DCC8] focus:border-[#DB9D47] focus:ring-[#DB9D47]"
            />
            <p className="text-xs text-[#87765E]">This form saves your name, phone and bio only.</p>
          </div>

          <Button
            onClick={() => setShowProfileConfirm(true)}
            disabled={loading}
            className="bg-[#DB9D47] hover:bg-[#C88B3A] text-white"
          >
            {loading ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Saving...
              </>
            ) : (
              <>
                <Save className="w-4 h-4 mr-2" />
                Save Changes
              </>
            )}
          </Button>
        </CardContent>
      </Card>

      {/* Change Password */}
      <Card className="border-[#E8DCC8]">
        <CardHeader>
          <CardTitle className="text-[#5C4A3A]">Change Password</CardTitle>
          <CardDescription className="text-[#87765E]">Update your password to keep your account secure</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <PasswordInput
            label="Current Password"
            id="currentPassword"
            value={passwordData.currentPassword}
            onChange={(value) => setPasswordData({ ...passwordData, currentPassword: value })}
            placeholder="••••••••"
            showStrength={false}
            className="border-[#E8DCC8] focus:border-[#DB9D47] focus:ring-[#DB9D47]"
          />

          <PasswordInput
            label="New Password"
            id="newPassword"
            value={passwordData.newPassword}
            onChange={(value) => setPasswordData({ ...passwordData, newPassword: value })}
            placeholder="••••••••"
            showStrength={true}
            userName={user.name}
            className="border-[#E8DCC8] focus:border-[#DB9D47] focus:ring-[#DB9D47]"
          />

          <ConfirmPasswordInput
            label="Confirm New Password"
            id="confirmPassword"
            value={passwordData.confirmPassword}
            onChange={(value) => setPasswordData({ ...passwordData, confirmPassword: value })}
            password={passwordData.newPassword}
            placeholder="••••••••"
            className="border-[#E8DCC8] focus:border-[#DB9D47] focus:ring-[#DB9D47]"
          />

          <Button
            onClick={() => {
              // Validate first before showing confirmation
              if (!passwordData.currentPassword || !passwordData.newPassword || !passwordData.confirmPassword) {
                toast.error('Please fill in all password fields');
                return;
              }
              if (passwordData.newPassword !== passwordData.confirmPassword) {
                toast.error('New passwords do not match');
                return;
              }

              // Comprehensive password validation
              const passwordValidation = validatePassword(passwordData.newPassword, user.name);
              if (!passwordValidation.isValid) {
                toast.error('Password does not meet security requirements', {
                  description: passwordValidation.issues[0] || 'Please create a stronger password'
                });
                return;
              }

              setShowPasswordConfirm(true);
            }}
            disabled={passwordLoading}
            className="bg-[#D98555] hover:bg-[#C77545] text-white"
          >
            {passwordLoading ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Updating...
              </>
            ) : (
              'Update Password'
            )}
          </Button>
        </CardContent>
      </Card>

      {/* Change Email */}
      <Card className="border-[#E8DCC8]">
        <CardHeader>
          <CardTitle className="text-[#5C4A3A]">Change Email Address</CardTitle>
          <CardDescription className="text-[#87765E]">
            Update your email address for account access and notifications
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="p-3 bg-amber-50 border border-amber-200 rounded-md">
            <div className="flex items-start gap-2">
              <AlertTriangle className="w-5 h-5 text-amber-600 flex-shrink-0 mt-0.5" />
              <div className="text-sm text-amber-900">
                <p className="font-semibold mb-1">Current email: {user.email}</p>
                <p>Changing your email will update your login credentials.</p>
              </div>
            </div>
          </div>

          <div className="space-y-2">
            <Label htmlFor="newEmail" className="text-[#5C4A3A]">
              New Email Address
            </Label>
            <div className="relative">
              <Mail className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-[#87765E]" />
              <Input
                id="newEmail"
                type="email"
                value={emailData.newEmail}
                onChange={(e) =>
                  setEmailData({
                    ...emailData,
                    newEmail: e.target.value,
                  })
                }
                placeholder="new.email@example.com"
                className="pl-9 border-[#E8DCC8] focus:border-[#DB9D47] focus:ring-[#DB9D47]"
              />
            </div>
          </div>

          <PasswordInput
            label="Current Password"
            id="emailChangePassword"
            value={emailData.password}
            onChange={(value) =>
              setEmailData({
                ...emailData,
                password: value,
              })
            }
            placeholder="••••••••"
            showStrength={false}
            className="border-[#E8DCC8] focus:border-[#DB9D47] focus:ring-[#DB9D47]"
          />

          <Button
            onClick={() => {
              // Validate first before showing confirmation
              if (!emailData.newEmail || !emailData.password) {
                toast.error('Please fill in all fields');
                return;
              }

              const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
              if (!emailRegex.test(emailData.newEmail)) {
                toast.error('Invalid email format');
                return;
              }

              if (emailData.newEmail.toLowerCase() === user.email.toLowerCase()) {
                toast.error('New email must be different from current email');
                return;
              }

              setShowEmailConfirm(true);
            }}
            disabled={emailLoading}
            className="bg-[#D98555] hover:bg-[#C77545] text-white"
          >
            {emailLoading ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Updating...
              </>
            ) : (
              <>
                <Mail className="w-4 h-4 mr-2" />
                Update Email
              </>
            )}
          </Button>
        </CardContent>
      </Card>

      {/* Profile Confirmation Dialog */}
      <AlertDialog open={showProfileConfirm} onOpenChange={setShowProfileConfirm}>
        <AlertDialogContent className="border-[#E8DCC8]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[#5C4A3A] flex items-center gap-2">
              <Save className="w-5 h-5 text-[#DB9D47]" />
              Confirm Profile Changes
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[#87765E]">
              Save changes to your name, phone and professional bio? Email and specialties are not changed here.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-[#E8DCC8] text-[#5C4A3A] hover:bg-[#FBF7EF]">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleSaveProfile}
              disabled={loading}
              className="bg-[#DB9D47] hover:bg-[#C88B3A] text-white"
            >
              Save Changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Password Confirmation Dialog */}
      <AlertDialog open={showPasswordConfirm} onOpenChange={setShowPasswordConfirm}>
        <AlertDialogContent className="border-[#E8DCC8]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[#D98555] flex items-center gap-2">
              <AlertTriangle className="w-5 h-5" />
              Confirm Password Change
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[#87765E] space-y-2">
              <p className="font-medium">⚠️ Important Security Update</p>
              <p>You are about to change your account password. After this change:</p>
              <ul className="list-disc list-inside space-y-1 ml-2">
                <li>You will need to use the new password to log in</li>
                <li>All active sessions will remain logged in</li>
                <li>Make sure to remember your new password</li>
              </ul>
              <p className="mt-3">Do you want to proceed with changing your password?</p>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-[#E8DCC8] text-[#5C4A3A] hover:bg-[#FBF7EF]">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleChangePassword}
              className="bg-[#D98555] hover:bg-[#C77545] text-white"
            >
              Yes, Change Password
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Email Change Confirmation Dialog */}
      <AlertDialog open={showEmailConfirm} onOpenChange={setShowEmailConfirm}>
        <AlertDialogContent className="border-[#E8DCC8]">
          <AlertDialogHeader>
            <AlertDialogTitle className="text-[#D98555] flex items-center gap-2">
              <Mail className="w-5 h-5" />
              Confirm Email Change
            </AlertDialogTitle>
            <AlertDialogDescription className="text-[#87765E] space-y-2">
              <p className="font-medium">⚠️ Important Account Update</p>
              <p>You are about to change your email address from:</p>
              <div className="bg-[#FBF7EF] p-3 rounded-md border border-[#E8DCC8]">
                <p className="text-[#5C4A3A] text-sm">
                  <span className="font-semibold">Current:</span> {user.email}
                </p>
                <p className="text-[#5C4A3A] text-sm mt-1">
                  <span className="font-semibold">New:</span> {emailData.newEmail}
                </p>
              </div>
              <p>After this change:</p>
              <ul className="list-disc list-inside space-y-1 ml-2">
                <li>Use your new email to log in to your account</li>
                <li>All notifications will be sent to your new email</li>
                <li>Your old email will no longer work for login</li>
              </ul>
              <p className="mt-3">Do you want to proceed with changing your email?</p>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel className="border-[#E8DCC8] text-[#5C4A3A] hover:bg-[#FBF7EF]">
              Cancel
            </AlertDialogCancel>
            <AlertDialogAction
              onClick={handleChangeEmail}
              className="bg-[#D98555] hover:bg-[#C77545] text-white"
            >
              Yes, Change Email
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
