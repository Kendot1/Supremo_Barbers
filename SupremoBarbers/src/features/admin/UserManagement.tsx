import { useState, useEffect, useRef } from 'react';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Label } from '../../components/ui/label';
import { Badge } from '../../components/ui/badge';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from '../../components/ui/table';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter,
  DialogHeader, DialogTitle, DialogTrigger
} from '../../components/ui/dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from '../../components/ui/select';
import { UserPlus, Search, Edit, CheckCircle2, XCircle, Loader2, Users, UserCheck, UserPlus as UserPlusIcon, Download } from 'lucide-react';
import { toast } from 'sonner';
import API from '../../services/api.service';
import {
  exportToCSV,
} from '../../utils/exportUtils';
import { Pagination } from '../../components/ui/pagination';

import { normalizeUserActiveStatus } from "../../utils/userActiveStatus";

interface UserData {
  id: string;
  name: string;
  email: string;
  role: string;
  isActive: boolean;
  joinDate: string;
  joinedAt: number | null;
  joinedAtSubMsNanoseconds: number | null;
}

// Only unambiguous ISO calendar dates or explicitly zoned timestamps are admitted.
function parseLoadedJoinDate(value: unknown): { epoch: number; subMsNanoseconds: number; dateOnly: boolean } | null {
  if (typeof value !== "string") return null;
  const match = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}):(\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}:?\d{2}))?$/.exec(value);
  if (!match) return null;
  const year = Number(match[1]), month = Number(match[2]), day = Number(match[3]);
  const calendar = new Date(0);
  calendar.setUTCFullYear(year, month - 1, day);
  calendar.setUTCHours(0, 0, 0, 0);
  if (calendar.getUTCFullYear() !== year || calendar.getUTCMonth() !== month - 1 || calendar.getUTCDate() !== day) return null;
  if (match[4] === undefined) return { epoch: calendar.getTime(), subMsNanoseconds: 0, dateOnly: true };
  if (Number(match[4]) >= 24 || Number(match[5]) >= 60 || Number(match[6]) >= 60) return null;
  // Date.parse exposes only milliseconds. Compare the remaining exact fractional
  // digits too; do not collapse contradictory aliases or a just-future instant.
  const fraction = (match[7] ?? "").padEnd(9, "0");
  const offset = match[8].length === 5 ? match[8].slice(0, 3) + ":" + match[8].slice(3) : match[8];
  const epoch = Date.parse(`${match[1]}-${match[2]}-${match[3]}T${match[4]}:${match[5]}:${match[6]}.${fraction.slice(0, 3)}${offset}`);
  const subMsNanoseconds = Number(fraction.slice(3));
  return Number.isFinite(epoch) ? { epoch, subMsNanoseconds, dateOnly: false } : null;
}

function loadedJoinDate(user: { createdAt?: unknown; created_at?: unknown }, readAt: number): Pick<UserData, "joinedAt" | "joinedAtSubMsNanoseconds" | "joinDate"> {
  const values = [user.createdAt, user.created_at].filter(value => value !== null && value !== undefined && value !== "");
  const parsed = values.map(parseLoadedJoinDate);
  const first = parsed[0];
  if (!first || parsed.some(value => !value || value.epoch !== first.epoch || value.subMsNanoseconds !== first.subMsNanoseconds)
    || !Number.isFinite(readAt) || first.epoch > readAt
    || (first.epoch === readAt && first.subMsNanoseconds > 0)) {
    return { joinedAt: null, joinedAtSubMsNanoseconds: null, joinDate: "Unavailable" };
  }
  // Date-only values keep their calendar day; a zoned timestamp retains the existing locale display.
  const dateOnly = parsed.every(value => value?.dateOnly);
  return { joinedAt: first.epoch, joinedAtSubMsNanoseconds: first.subMsNanoseconds, joinDate: new Date(first.epoch).toLocaleDateString("en-US", {
    year: "numeric", month: "short", day: "numeric", ...(dateOnly ? { timeZone: "UTC" } : {}),
  }) };
}

export function UserManagement() {
  const [directory, setDirectory] = useState<{
    status: "loading" | "ready" | "error"; request: number; readAt: number | null; users: UserData[];
  }>({ status: "loading", request: 0, readAt: null, users: [] });
  const directoryRequest = useRef(0);
  const directoryMounted = useRef(false);
  const users = directory.users;
  const directoryReady = directory.status === "ready";
  const isLoading = directory.status === "loading";
  const [searchTerm, setSearchTerm] = useState('');
  const [userSort, setUserSort] = useState<'name-asc' | 'name-desc' | 'joined-desc'>('name-asc');
  const [filterRole, setFilterRole] = useState('customer'); // Changed default to 'customer'
  const [isAddDialogOpen, setIsAddDialogOpen] = useState(false);
  const [newUser, setNewUser] = useState({
    name: '',
    username: '',
    email: '',
    password: '',
    role: 'customer',
  });
  const [currentPage, setCurrentPage] = useState(1);
  const [usersPerPage, setUsersPerPage] = useState(10);
  const [viewingUser, setViewingUser] = useState<UserData | null>(null);

  const fetchUsers = async () => {
    if (!directoryMounted.current) return;
    const request = ++directoryRequest.current;
    setDirectory({ status: "loading", request, readAt: null, users: [] });
    setViewingUser(null);
    setCurrentPage(1);
    try {
      const fetchedUsers = await API.users.getAll();
      if (!Array.isArray(fetchedUsers) || fetchedUsers.some(user => !user || typeof user !== "object" || typeof user.role !== "string")) {
        throw new Error("Invalid customer directory response");
      }
      const customerUsers = fetchedUsers.filter(user => user.role === 'customer');
      const readAt = Date.now();
      const formattedUsers: UserData[] = customerUsers.map(user => {
        const id = user.id || user._id;
        if (typeof id !== "string" || !id.trim() || typeof user.name !== "string" || typeof user.email !== "string") {
          throw new Error("Invalid customer directory response");
        }
        return {
          id, name: user.name, email: user.email, role: user.role,
          isActive: normalizeUserActiveStatus(user),
          ...loadedJoinDate(user, readAt),
        };
      });
      if (new Set(formattedUsers.map(user => user.id)).size !== formattedUsers.length) {
        throw new Error("Invalid customer directory response");
      }
      if (directoryMounted.current && request === directoryRequest.current) {
        setDirectory({ status: "ready", request, readAt, users: formattedUsers });
      }
    } catch {
      if (directoryMounted.current && request === directoryRequest.current) {
        setDirectory({ status: "error", request, readAt: null, users: [] });
      }
    }
  };

  useEffect(() => {
    directoryMounted.current = true;
    void fetchUsers();
    return () => {
      directoryMounted.current = false;
      directoryRequest.current++;
    };
  }, []);

  // These counts describe only the successfully returned customer list.
  const totalCustomers = directoryReady ? users.length : null;
  const activeCustomers = directoryReady ? users.filter(user => user.isActive).length : null;
  const unknownJoinDates = directoryReady ? users.filter(user => user.joinedAt === null).length : null;
  const readAt = directory.readAt;
  const thirtyDaysAgo = readAt === null ? null : readAt - 30 * 24 * 60 * 60 * 1000;
  const newCustomers = directoryReady && thirtyDaysAgo !== null && readAt !== null
    ? users.filter(user => user.joinedAt !== null && user.joinedAt >= thirtyDaysAgo && (user.joinedAt < readAt || (user.joinedAt === readAt && user.joinedAtSubMsNanoseconds === 0))).length
    : null;

  const filteredUsers = users.filter(user => {
    const statusText = user.isActive ? 'active' : 'inactive';
    const matchesSearch =
      user.id.toLowerCase().includes(searchTerm.toLowerCase()) ||
      user.name.toLowerCase().includes(searchTerm.toLowerCase()) ||
      user.email.toLowerCase().includes(searchTerm.toLowerCase()) ||
      user.role.toLowerCase().includes(searchTerm.toLowerCase()) ||
      statusText.includes(searchTerm.toLowerCase()) ||
      (user.joinedAt !== null && user.joinDate.includes(searchTerm));
    return matchesSearch;
  });

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, userSort]);

  const sortedUsers = [...filteredUsers].sort((a, b) => {
    const nameOrder = a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
    const exactNameOrder = a.name.localeCompare(b.name);
    let comparison = 0;
    if (userSort === 'name-asc') comparison = nameOrder || exactNameOrder;
    else if (userSort === 'name-desc') comparison = -(nameOrder || exactNameOrder);
    else {
      const dateA = a.joinedAt;
      const dateB = b.joinedAt;
      if ((dateA !== null) !== (dateB !== null)) comparison = dateA !== null ? -1 : 1;
      else if (dateA !== null && dateB !== null) comparison = dateB - dateA || (b.joinedAtSubMsNanoseconds ?? 0) - (a.joinedAtSubMsNanoseconds ?? 0);
    }
    return comparison || a.name.localeCompare(b.name, undefined, { sensitivity: 'base' }) || a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  });

  const handleAddUser = async () => {
    if (!newUser.name || !newUser.username || !newUser.email || !newUser.password) {
      toast.error('Please fill in all fields (Name, Username, Email, and Password)');
      return;
    }

    try {
      // Count only accounts returned by the loaded directory, not a provisional user.
      setIsAddDialogOpen(false);

      const userPayload = { ...newUser };
      setNewUser({ name: '', username: '', email: '', password: '', role: 'customer' });

      // Execute network transaction in background
      await API.users.create({
        name: userPayload.name,
        username: userPayload.username,
        email: userPayload.email,
        password: userPayload.password,
        role: userPayload.role,
        phone: '', // Handled by Supabase later
      });

      toast.success('User added successfully');

      // Refresh list to sync real database IDs behind the scenes
      fetchUsers();
    } catch (error) {
      console.error('Error creating user:', error);
      toast.error('Failed to create user');
      // Refresh the loaded directory on failure
      fetchUsers();
    }
  };

  const handleExportToCSV = () => {
    if (!directoryReady || !directoryMounted.current || directory.request !== directoryRequest.current) {
      toast.error('Customer list is not available to export');
      return;
    }
    if (filteredUsers.length === 0) {
      toast.error('No customers to export');
      return;
    }

    const headers = ['Name', 'Email', 'Role', 'Status', 'Join Date'];
    const formattedUsers = sortedUsers.map(user => ({
      'Name': user.name,
      'Email': user.email,
      'Role': user.role,
      'Status': user.isActive ? 'Active' : 'Inactive',
      'Join Date': user.joinDate,
    }));
    try {
      exportToCSV(formattedUsers, headers, 'customers-loaded');
      toast.success(`Prepared CSV for ${formattedUsers.length} loaded customers.`);
    } catch {
      toast.error('Could not prepare customer CSV');
    }
  };

  const indexOfLastUser = currentPage * usersPerPage;
  const indexOfFirstUser = indexOfLastUser - usersPerPage;
  const currentUsers = sortedUsers.slice(indexOfFirstUser, indexOfLastUser);

  return (
    <>
      {/* Analytics Cards */}
      <div className="grid grid-cols-3 gap-2 sm:gap-3 md:gap-4 mb-4 md:mb-6">
        <Card className="border-[#DB9D47]/20 bg-gradient-to-br from-white to-amber-50/30">
          <CardContent className="pt-3 sm:pt-4 md:pt-6 p-2.5 sm:p-3 md:p-6">
            <div className="flex items-center justify-between gap-1">
              <div className="min-w-0">
                <p className="text-[10px] sm:text-xs md:text-sm text-muted-foreground mb-0.5 sm:mb-1"><span className="hidden sm:inline">Loaded Customers</span><span className="sm:hidden">Loaded</span></p>
                <p className="text-lg sm:text-xl md:text-3xl font-bold text-[#DB9D47]">{totalCustomers ?? "—"}</p>
              </div>
              <div className="h-8 w-8 sm:h-10 sm:w-10 md:h-12 md:w-12 rounded-full bg-[#DB9D47]/10 flex items-center justify-center flex-shrink-0">
                <Users className="w-4 h-4 sm:w-5 sm:h-5 md:w-6 md:h-6 text-[#DB9D47]" />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border-green-500/20 bg-gradient-to-br from-white to-green-50/30">
          <CardContent className="pt-3 sm:pt-4 md:pt-6 p-2.5 sm:p-3 md:p-6">
            <div className="flex items-center justify-between gap-1">
              <div className="min-w-0">
                <p className="text-[10px] sm:text-xs md:text-sm text-muted-foreground mb-0.5 sm:mb-1"><span className="hidden sm:inline">Loaded Active</span><span className="sm:hidden">Active loaded</span></p>
                <p className="text-lg sm:text-xl md:text-3xl font-bold text-green-600">{activeCustomers ?? "—"}</p>
              </div>
              <div className="h-8 w-8 sm:h-10 sm:w-10 md:h-12 md:w-12 rounded-full bg-green-500/10 flex items-center justify-center flex-shrink-0">
                <UserCheck className="w-4 h-4 sm:w-5 sm:h-5 md:w-6 md:h-6 text-green-600" />
              </div>
            </div>
          </CardContent>
        </Card>

        <Card className="border-blue-500/20 bg-gradient-to-br from-white to-blue-50/30">
          <CardContent className="pt-3 sm:pt-4 md:pt-6 p-2.5 sm:p-3 md:p-6">
            <div className="flex items-center justify-between gap-1">
              <div className="min-w-0">
                <p className="text-[10px] sm:text-xs md:text-sm text-muted-foreground mb-0.5 sm:mb-1"><span className="hidden sm:inline">Known joins (30 days)</span><span className="sm:hidden">Known joins</span></p>
                <p className="text-lg sm:text-xl md:text-3xl font-bold text-blue-600">{newCustomers ?? "—"}</p>
              </div>
              <div className="h-8 w-8 sm:h-10 sm:w-10 md:h-12 md:w-12 rounded-full bg-blue-500/10 flex items-center justify-center flex-shrink-0">
                <UserPlusIcon className="w-4 h-4 sm:w-5 sm:h-5 md:w-6 md:h-6 text-blue-600" />
              </div>
            </div>
          </CardContent>
        </Card>
      </div>

      <Card>
        <CardHeader className="px-3 py-3 sm:px-6 sm:py-4">
          <div className="flex items-center justify-between">
            <div className="min-w-0">
              <CardTitle className="text-sm md:text-base">Customer Management</CardTitle>
              <CardDescription className="text-xs md:text-sm hidden sm:block">View loaded customer accounts. Account status is read-only here. Staff and admin role assignment is not available in this section.</CardDescription>
            </div>
            <div className="flex items-center gap-2 flex-shrink-0">
              <Dialog open={isAddDialogOpen} onOpenChange={setIsAddDialogOpen}>
                <DialogTrigger asChild>
                  <Button className="bg-[#DB9D47] hover:bg-[#C88A35] text-white text-xs md:text-sm px-2 md:px-4">
                    <UserPlus className="w-4 h-4 mr-1.5" />
                    <span>Add Customer</span>
                  </Button>
                </DialogTrigger>
                <DialogContent>
                  <DialogHeader>
                    <DialogTitle>Add New Customer</DialogTitle>
                    <DialogDescription>Create a customer account only. This does not assign staff or admin permissions.</DialogDescription>
                  </DialogHeader>
                  <div className="space-y-4 py-4">
                    <div className="space-y-2">
                      <Label htmlFor="name">Full Name</Label>
                      <Input
                        id="name"
                        value={newUser.name}
                        onChange={(e) => setNewUser({ ...newUser, name: e.target.value })}
                        placeholder="John Doe"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="username">Username</Label>
                      <Input
                        id="username"
                        value={newUser.username}
                        onChange={(e) => setNewUser({ ...newUser, username: e.target.value })}
                        placeholder="johndoe123"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="email">Email</Label>
                      <Input
                        id="email"
                        type="email"
                        value={newUser.email}
                        onChange={(e) => setNewUser({ ...newUser, email: e.target.value })}
                        placeholder="john@example.com"
                      />
                    </div>
                    <div className="space-y-2">
                      <Label htmlFor="password">Password</Label>
                      <Input
                        id="password"
                        type="password"
                        value={newUser.password}
                        onChange={(e) => setNewUser({ ...newUser, password: e.target.value })}
                        placeholder="••••••••"
                        autoComplete="new-password"
                      />
                    </div>
                  </div>
                  <DialogFooter className="mt-6 gap-2">
                    <Button
                      variant="outline"
                      onClick={() => setIsAddDialogOpen(false)}
                    >
                      Cancel
                    </Button>
                    <Button
                      onClick={handleAddUser}
                      className="bg-[#DB9D47] hover:bg-[#C88D3F] text-white"
                    >
                      Add Customer
                    </Button>
                  </DialogFooter>
                </DialogContent>
              </Dialog>
              <Button
                onClick={handleExportToCSV}
                disabled={!directoryReady || filteredUsers.length === 0}
                variant="outline"
                className="border-[#DB9D47] text-[#DB9D47] hover:bg-[#FBF7EF] text-xs md:text-sm px-2 md:px-4"
              >
                <Download className="w-4 h-4 mr-1.5" />
                <span>Export Loaded CSV</span>
              </Button>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-3 md:space-y-4 px-3 sm:px-6">
          {directoryReady && unknownJoinDates !== null && unknownJoinDates > 0 && (
            <p className="text-xs text-muted-foreground" role="status">{unknownJoinDates} loaded customer join dates are unavailable; omitted from known recent joins.</p>
          )}
          <p className="text-xs text-muted-foreground">Counts refer to the loaded customer list only. Booking history is not provided here.</p>
          {/* Filters */}
          <div className="flex gap-2 sm:gap-3">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-slate-400" />
              <Input
                placeholder="Search customers..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-9 text-sm"
              />
            </div>
            <Select value={userSort} onValueChange={(value: 'name-asc' | 'name-desc' | 'joined-desc') => setUserSort(value)}>
              <SelectTrigger aria-label="Sort customers" className="w-40">
                <SelectValue placeholder="Sort by" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="name-asc">Name A–Z</SelectItem>
                <SelectItem value="name-desc">Name Z–A</SelectItem>
                <SelectItem value="joined-desc">Newest known join date</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Users Table */}
          <div className="border rounded-lg overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead className="text-xs sm:text-sm">Name</TableHead>
                  <TableHead className="hidden sm:table-cell text-xs sm:text-sm">Email</TableHead>
                  <TableHead className="text-xs sm:text-sm">Status</TableHead>
                  <TableHead className="hidden md:table-cell text-xs sm:text-sm">Join Date</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(isLoading || directory.status === "error") ? (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center py-8">
                      {isLoading ? (
                        <><Loader2 className="w-6 h-6 animate-spin mx-auto mb-2" />
                          <p role="status" className="text-sm text-muted-foreground">Loading customers…</p></>
                      ) : (
                        <><p role="alert" className="text-sm text-muted-foreground">Customer list could not be loaded. Counts and export are unavailable.</p>
                          <Button variant="outline" onClick={() => void fetchUsers()} className="mt-2">Retry</Button></>
                      )}
                    </TableCell>
                  </TableRow>
                ) : currentUsers.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={4} className="text-center py-8">
                      <p className="text-sm text-muted-foreground">{users.length === 0 ? "No customers in the loaded list." : "No loaded customers match your filters."}</p>
                    </TableCell>
                  </TableRow>
                ) : currentUsers.map((user) => (
                  <TableRow 
                    key={user.id}
                    className="hover:bg-[#FBF7EF] cursor-pointer"
                    onClick={(e) => {
                      if (!(e.target as HTMLElement).closest('button, a')) {
                        setViewingUser(user);
                      }
                    }}
                  >
                    <TableCell className="text-xs sm:text-sm py-2.5 sm:py-3">
                      <div>
                        {user.name}
                        <div className="sm:hidden text-[10px] text-muted-foreground mt-0.5 truncate max-w-[160px]">{user.email}</div>
                      </div>
                    </TableCell>
                    <TableCell className="text-xs sm:text-sm hidden sm:table-cell">{user.email}</TableCell>
                    <TableCell className="py-2.5 sm:py-3">
                      <Badge variant={user.isActive ? 'default' : 'secondary'} className={`text-[10px] sm:text-xs ${user.isActive ? 'bg-green-100 text-green-700 border-green-200' : 'bg-red-100 text-red-700 border-red-200'}`}>
                        {user.isActive ? (
                          <CheckCircle2 className="w-2.5 h-2.5 sm:w-3 sm:h-3 mr-0.5 sm:mr-1" />
                        ) : (
                          <XCircle className="w-2.5 h-2.5 sm:w-3 sm:h-3 mr-0.5 sm:mr-1" />
                        )}
                        <span className="hidden sm:inline">{user.isActive ? 'Active' : 'Inactive'}</span>
                        <span className="sm:hidden">{user.isActive ? 'On' : 'Off'}</span>
                      </Badge>
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-xs sm:text-sm">{user.joinDate}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </div>
          {directoryReady && filteredUsers.length > 0 && <Pagination
            totalItems={filteredUsers.length}
            itemsPerPage={usersPerPage}
            currentPage={currentPage}
            totalPages={Math.ceil(filteredUsers.length / usersPerPage)}
            onPageChange={setCurrentPage}
            onItemsPerPageChange={(newSize) => {
              setUsersPerPage(newSize);
              setCurrentPage(1);
            }}
          />}
        </CardContent>


        {/* View User Details Dialog (Mobile View) */}
        <Dialog open={!!viewingUser} onOpenChange={(open) => !open && setViewingUser(null)}>
          <DialogContent className="sm:max-w-md bg-[#FBF7EF] border-[#E8DCC8]">
            <DialogHeader>
              <DialogTitle className="text-[#5C4A3A]">User Details</DialogTitle>
              <DialogDescription className="text-[#87765E]">
                Information available in the loaded customer list.
              </DialogDescription>
            </DialogHeader>
            
            {viewingUser && (
              <div className="space-y-4 py-4">
                <div className="grid grid-cols-3 gap-2 border-b border-[#E8DCC8] pb-3">
                  <span className="text-[#87765E] text-sm">Full Name</span>
                  <span className="col-span-2 text-[#5C4A3A] font-medium text-sm">{viewingUser.name}</span>
                </div>
                <div className="grid grid-cols-3 gap-2 border-b border-[#E8DCC8] pb-3">
                  <span className="text-[#87765E] text-sm">Email</span>
                  <span className="col-span-2 text-[#5C4A3A] text-sm break-all">{viewingUser.email}</span>
                </div>
                <div className="grid grid-cols-3 gap-2 border-b border-[#E8DCC8] pb-3">
                  <span className="text-[#87765E] text-sm">Role</span>
                  <span className="col-span-2">
                    <Badge variant="outline" className="bg-[#E8DCC8] text-[#5C4A3A]">
                      {viewingUser.role}
                    </Badge>
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 border-b border-[#E8DCC8] pb-3">
                  <span className="text-[#87765E] text-sm">Status</span>
                  <span className="col-span-2">
                    <Badge variant="outline" className={viewingUser.isActive ? "bg-green-50 text-green-700 border-green-200" : "bg-red-50 text-red-700 border-red-200"}>
                      {viewingUser.isActive ? 'Active' : 'Inactive'}
                    </Badge>
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 pt-1">
                  <span className="text-[#87765E] text-sm">Join Date</span>
                  <span className="col-span-2 text-[#5C4A3A] text-sm">{viewingUser.joinDate}</span>
                </div>
              </div>
            )}
            
            <div className="mt-2 flex justify-end">
              <Button 
                className="bg-[#DB9D47] hover:bg-[#C88A35] text-white" 
                onClick={() => setViewingUser(null)}
              >
                Close
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      </Card>
    </>
  );
}