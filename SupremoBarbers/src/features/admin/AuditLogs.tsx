import { useState, useEffect } from 'react';
import API from '../../services/api.service';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '../../components/ui/card';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';
import { Badge } from '../../components/ui/badge';
import {
  Table, TableBody, TableCell, TableHead, TableHeader, TableRow
} from '../../components/ui/table';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue
} from '../../components/ui/select';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger
} from '../../components/ui/dropdown-menu';
import { Search, Activity, Download, FileText, FileSpreadsheet, TrendingUp, AlertTriangle, CheckCircle, XCircle } from 'lucide-react';
import { toast } from 'sonner@2.0.3';
import { exportToCSV } from '../../utils/exportUtils';
import { captureStoredAuthRequestFence, getStoredAuthToken } from '../../utils/authStorage';
import { sortAuditLogs } from '../../utils/auditLogSorting';
import { matchesAuditStatus } from '../../utils/auditLogStatus';
import { Pagination } from '../../components/ui/pagination';
import { usePagination } from '../../hooks/usePagination';

// Match database schema from migration
interface AuditLog {
  id: string;
  userId: string;
  userRole: 'customer' | 'barber' | 'admin' | 'system';
  userName?: string;
  userEmail?: string;
  action: string;
  entityType?: string;
  entityId?: string;
  description?: string; // Legacy field for backwards compatibility
  details?: { // New JSONB field containing description and metadata
    description?: string;
    [key: string]: any;
  };
  status: 'success' | 'error' | 'warning';
  metadata?: Record<string, any>;
  ipAddress?: string;
  userAgent?: string;
  createdAt: string;
}

type AuditLogLoad =
  | { status: 'loading' | 'error' }
  | { status: 'ready'; logs: AuditLog[]; isCurrent: () => boolean };

interface AuditLogsProps {
  isActive?: boolean;
}

export function AuditLogs({ isActive = true }: AuditLogsProps) {
  const [load, setLoad] = useState<AuditLogLoad>({ status: 'loading' });
  const [searchTerm, setSearchTerm] = useState('');
  const [filterStatus, setFilterStatus] = useState('all');
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('desc');
  const [currentPage, setCurrentPage] = useState(1);
  const [logsPerPage, setLogsPerPage] = useState(10);

  // One active request owns each loaded snapshot. Retire it on cleanup
  // and whenever the existing local auth generation no longer matches.
  useEffect(() => {
    let mounted = true;
    const token = getStoredAuthToken();
    const sessionCurrent = token ? captureStoredAuthRequestFence(token) : () => false;
    const isCurrent = () => mounted && isActive && sessionCurrent();

    const fetchLogs = async () => {
      if (!isCurrent()) {
        if (mounted) setLoad({ status: 'error' });
        return;
      }
      setLoad({ status: 'loading' });
      try {
        const data = await API.auditLogs.getAll();
        if (!mounted) return;
        if (!isCurrent() || !Array.isArray(data)) {
          setLoad({ status: 'error' });
          return;
        }
        const rows: AuditLog[] = [];
        for (const log of data) {
          if (log === null || typeof log !== 'object' || Array.isArray(log)) {
            setLoad({ status: 'error' });
            return;
          }
          rows.push(log);
        }
        if (!isCurrent()) {
          setLoad({ status: 'error' });
          return;
        }
        setCurrentPage(1);
        setLoad({ status: 'ready', logs: rows, isCurrent });
      } catch {
        if (mounted) setLoad({ status: 'error' });
      }
    };

    if (isActive) void fetchLogs();
    else setLoad({ status: 'error' });
    return () => { mounted = false; };
  }, [isActive]);

  const activeLoad = isActive && load.status === 'ready' && load.isCurrent() ? load : null;
  const logs = activeLoad?.logs ?? [];
  const isLoading = isActive && load.status === 'loading';
  const loadError = isActive && !isLoading && !activeLoad;

  // Extract description from either legacy field or new details JSONB field
  const getDescription = (log: AuditLog): string => {
    // Try details.description first (new schema)
    if (log.details && log.details.description) {
      return log.details.description;
    }
    // Fallback to legacy description field
    if (log.description) {
      return log.description;
    }
    return '';
  };

  // Display actor identity only when a human-readable name or email is available.
  // Raw record identifiers remain internal, not actor labels.
  const getActorDisplay = (log: AuditLog): string => {
    if (typeof log.userName === 'string' && log.userName.trim()) return log.userName;
    if (typeof log.userEmail === 'string' && log.userEmail.trim()) return log.userEmail;
    return 'Unavailable actor';
  };

  const filteredLogs = logs.filter(log => {
    const description = getDescription(log);
    const matchesSearch =
      (log.userName?.toLowerCase() || '').includes(searchTerm.toLowerCase()) ||
      (log.userEmail?.toLowerCase() || '').includes(searchTerm.toLowerCase()) ||
      (log.action?.toLowerCase() || '').includes(searchTerm.toLowerCase()) ||
      (description?.toLowerCase() || '').includes(searchTerm.toLowerCase()) ||
      (log.entityType?.toLowerCase() || '').includes(searchTerm.toLowerCase());
    const matchesStatus = matchesAuditStatus(log.status, filterStatus);
    return matchesSearch && matchesStatus;
  });

  const sortedLogs = sortAuditLogs(filteredLogs, sortDirection);

  useEffect(() => {
    setCurrentPage(1);
  }, [searchTerm, filterStatus, sortDirection]);

  const getStatusBadgeVariant = (status: string) => {
    switch (status) {
      case 'success': return 'default';
      case 'warning': return 'secondary';
      case 'error': return 'destructive';
      default: return 'outline';
    }
  };

  // Format action names from snake_case to readable format
  const formatActionName = (action: string): string => {
    if (!action) return '';

    // Split by underscore and capitalize each word
    return action
      .split('_')
      .map(word => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
      .join(' ');
  };


  const handleExportCSV = () => {
    if (!activeLoad?.isCurrent()) {
      toast.error('Audit logs unavailable. Reopen Audit Logs to try again.');
      return;
    }
    if (sortedLogs.length === 0) {
      toast.error('No loaded audit logs match the current filters.');
      return;
    }

    const headers = ['Timestamp', 'User', 'Role', 'Action', 'Entity Type', 'Description', 'Status', 'Scope'];
    const scope = `Loaded matching audit rows only (${sortedLogs.length} of ${activeLoad.logs.length} rows loaded). Full history and branch coverage are unverified. Recorded labels are not proof of committed actions.`;
    try {
      const exportData = sortedLogs.map(log => ({
        'Timestamp': new Date(log.createdAt).toLocaleString(),
        'User': log.userName || 'Unavailable actor',
        'Role': log.userRole || 'Unknown',
        'Action': log.action,
        'Entity Type': log.entityType || '',
        'Description': getDescription(log),
        'Status': log.status.charAt(0).toUpperCase() + log.status.slice(1),
        'Scope': scope,
      }));
      if (!activeLoad.isCurrent()) return;
      const result = exportToCSV(
        exportData, headers, 'supremo-barber-audit-logs-loaded',
        () => activeLoad.isCurrent(),
      );
      if (!activeLoad.isCurrent() || result === 'retired') return;
      if (result === 'requested') {
        toast.info(`CSV export requested for ${exportData.length} loaded matching audit logs. Check your browser downloads.`);
      } else if (result === 'unsupported') {
        toast.error('CSV download is unavailable in this browser.');
      }
    } catch {
      if (activeLoad.isCurrent()) toast.error('Could not request the loaded audit CSV.');
    }
  };

  // Calculate stats
  const totalLogs = logs.length;
  const successLogs = logs.filter(l => l.status === 'success').length;
  const pendingLogs = logs.filter(l => l.status === 'warning').length;
  const failedLogs = logs.filter((log: AuditLog) => matchesAuditStatus(log.status, 'error')).length;

  // Get current logs to display
  const indexOfLastLog = currentPage * logsPerPage;
  const indexOfFirstLog = indexOfLastLog - logsPerPage;
  const currentLogs = sortedLogs.slice(indexOfFirstLog, indexOfLastLog);

  return (
    <div className="space-y-6">
      {/* Stats Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 sm:gap-4">
        <div className="flex flex-col p-3 sm:p-4 bg-white rounded-lg border border-[#E8DCC8] hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between mb-2">
            <div className="bg-[#DB9D47] p-2 sm:p-2.5 rounded-lg">
              <Activity className="w-4 h-4 sm:w-5 sm:h-5 text-white" />
            </div>
            <TrendingUp className="w-3 h-3 sm:w-4 sm:h-4 text-[#94A670]" />
          </div>
          <p className="text-xl sm:text-2xl text-[#5C4A3A] mb-1 truncate">{activeLoad ? totalLogs : '—'}</p>
          <p className="text-xs sm:text-sm text-[#87765E] truncate">Loaded Logs</p>
        </div>

        <div className="flex flex-col p-3 sm:p-4 bg-white rounded-lg border border-[#E8DCC8] hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between mb-2">
            <div className="bg-[#94A670] p-2 sm:p-2.5 rounded-lg">
              <CheckCircle className="w-4 h-4 sm:w-5 sm:h-5 text-white" />
            </div>
            <TrendingUp className="w-3 h-3 sm:w-4 sm:h-4 text-[#94A670]" />
          </div>
          <p className="text-xl sm:text-2xl text-[#5C4A3A] mb-1 truncate">{activeLoad ? successLogs : '—'}</p>
          <p className="text-xs sm:text-sm text-[#87765E] truncate">Success</p>
        </div>

        <div className="flex flex-col p-3 sm:p-4 bg-white rounded-lg border border-[#E8DCC8] hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between mb-2">
            <div className="bg-[#F59E0B] p-2 sm:p-2.5 rounded-lg">
              <AlertTriangle className="w-4 h-4 sm:w-5 sm:h-5 text-white" />
            </div>
            <TrendingUp className="w-3 h-3 sm:w-4 sm:h-4 text-[#94A670]" />
          </div>
          <p className="text-xl sm:text-2xl text-[#5C4A3A] mb-1 truncate">{activeLoad ? pendingLogs : '—'}</p>
          <p className="text-xs sm:text-sm text-[#87765E] truncate">Warning</p>
        </div>

        <div className="flex flex-col p-3 sm:p-4 bg-white rounded-lg border border-[#E8DCC8] hover:shadow-md transition-shadow">
          <div className="flex items-center justify-between mb-2">
            <div className="bg-[#DC2626] p-2 sm:p-2.5 rounded-lg">
              <XCircle className="w-4 h-4 sm:w-5 sm:h-5 text-white" />
            </div>
            <TrendingUp className="w-3 h-3 sm:w-4 sm:h-4 text-[#94A670]" />
          </div>
          <p className="text-xl sm:text-2xl text-[#5C4A3A] mb-1 truncate">{activeLoad ? failedLogs : '—'}</p>
          <p className="text-xs sm:text-sm text-[#87765E] truncate">Failed</p>
        </div>
      </div>

      {/* Audit Logs Table */}
      <Card className="border-[#E8DCC8]">
        <CardHeader>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-2">
              <Activity className="w-5 h-5 text-[#DB9D47]" />
              <div>
                <CardTitle className="text-[#5C4A3A]">Audit Logs</CardTitle>
                <CardDescription className="text-[#87765E]">Recorded activity. Statistics and CSV reflect loaded rows only; full history and branch coverage are unverified. Client reports and legacy entries are not evidence of committed actions; statistics reflect recorded labels.</CardDescription>
              </div>
            </div>
            <DropdownMenu>

              <Button type="button" onClick={handleExportCSV} disabled={!activeLoad || sortedLogs.length === 0} aria-label="Export loaded matching audit logs as CSV" className="bg-[#DB9D47] hover:bg-[#C88A35] text-white">
                <Download className="w-4 h-4 mr-2" />
                Export loaded CSV
              </Button>

            </DropdownMenu>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          {/* Filters */}
          <div className="flex flex-col sm:flex-row gap-4">
            <div className="relative flex-1">
              <Search className="absolute left-3 top-1/2 transform -translate-y-1/2 w-4 h-4 text-slate-400" />
              <Input
                placeholder="Search logs..."
                value={searchTerm}
                onChange={(e) => setSearchTerm(e.target.value)}
                className="pl-9"
              />
            </div>
            <Select value={filterStatus} onValueChange={setFilterStatus}>
              <SelectTrigger className="w-full sm:w-48">
                <SelectValue placeholder="Filter by status" />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">All Statuses</SelectItem>
                <SelectItem value="success">Success</SelectItem>
                <SelectItem value="warning">Warning</SelectItem>
                <SelectItem value="error">Failed</SelectItem>
              </SelectContent>
            </Select>
          </div>

          {/* Results Count */}
          <div className="text-sm text-[#87765E]">
            {activeLoad ? `Showing ${filteredLogs.length} of ${logs.length} loaded logs` : isLoading ? 'Loading audit logs…' : 'Loaded audit logs unavailable.'}
          </div>

          {/* Logs Table */}
          <div className="border rounded-lg border-[#E8DCC8] overflow-x-auto">
            <Table>
              <TableHeader>
                <TableRow className="bg-[#FBF7EF] hover:bg-[#FBF7EF]">
                  <TableHead className="text-[#5C4A3A]">
                    <Button
                      variant="ghost"
                      className="h-auto p-0 font-medium text-[#5C4A3A] hover:bg-transparent"
                      onClick={() => setSortDirection((current: 'asc' | 'desc') => current === 'desc' ? 'asc' : 'desc')}
                      aria-label={`Sort audit logs ${sortDirection === 'desc' ? 'oldest first' : 'newest first'}`}
                    >
                      Timestamp {sortDirection === 'desc' ? '↓' : '↑'}
                    </Button>
                  </TableHead>
                  <TableHead className="text-[#5C4A3A] hidden md:table-cell">User</TableHead>
                  <TableHead className="text-[#5C4A3A]">Action</TableHead>
                  <TableHead className="text-[#5C4A3A] hidden lg:table-cell">Details</TableHead>
                  <TableHead className="text-[#5C4A3A]">Status</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {activeLoad && currentLogs.length === 0 ? (
                  <TableRow>
                    <TableCell colSpan={5} className="text-center py-8 text-[#87765E]">
                      No loaded audit logs found matching your criteria
                    </TableCell>
                  </TableRow>
                ) : (
                  currentLogs.map((log, index) => (
                    <TableRow key={`audit-log-${log.id || index}`} className="hover:bg-[#FFFDF8]">
                      <TableCell className="text-sm text-[#87765E]">
                        {new Date(log.createdAt).toLocaleDateString('en-US', { month: 'short', day: 'numeric' })}
                        <div className="text-xs">{new Date(log.createdAt).toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit' })}</div>
                      </TableCell>
                      <TableCell className="text-[#5C4A3A] hidden md:table-cell">
                        {getActorDisplay(log)}
                      </TableCell>
                      <TableCell className="text-sm text-[#5C4A3A]">{formatActionName(log.action)}</TableCell>
                      <TableCell className="text-sm text-[#87765E] hidden lg:table-cell">{getDescription(log)}</TableCell>
                      <TableCell>
                        <Badge variant={getStatusBadgeVariant(log.status)} className="text-xs whitespace-nowrap">
                          {log.status}
                        </Badge>
                      </TableCell>
                    </TableRow>
                  ))
                )}
              </TableBody>
            </Table>
          </div>

          {/* Pagination */}
          {activeLoad && (
          <Pagination
            totalItems={sortedLogs.length}
            itemsPerPage={logsPerPage}
            currentPage={currentPage}
            totalPages={Math.max(1, Math.ceil(sortedLogs.length / logsPerPage))}
            onPageChange={setCurrentPage}
            onItemsPerPageChange={(newSize) => {
              setLogsPerPage(newSize);
              setCurrentPage(1); // Reset to first page when changing page size
            }}
          />
          )}

          {/* Loading State */}
          {isLoading && (
            <div className="text-center py-8 text-[#87765E]">
              Loading audit logs...
            </div>
          )}

          {/* Empty State */}
          {!isLoading && loadError && (
            <div role="alert" className="text-center py-8 text-red-700">
              Could not load audit logs. Try refreshing this section.
            </div>
          )}
          {activeLoad && logs.length === 0 && (
            <div className="text-center py-8 text-[#87765E]">
              <Activity className="w-12 h-12 mx-auto mb-4 text-[#E8DCC8]" />
              <p>No audit logs were returned in this load.</p>
              <p className="text-sm mt-2">This does not establish that the complete audit history is empty.</p>
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}