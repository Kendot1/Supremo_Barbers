import { useState, useEffect, useRef } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Calendar } from "../../components/ui/calendar";
import { Badge } from "../../components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "../../components/ui/select";
import {
  Calendar as CalendarIcon,
  Clock,
  User,
  Loader2,
  RefreshCw,
  AlertCircle,
  CheckCircle,
  XCircle,
} from "lucide-react";
import API from "../../services/api.service";
import type { User as UserType, Appointment } from "../../types/domain";
import { toast } from "sonner";
import { isActiveAppointmentStatus, isTerminalAppointmentStatus, parseDateOnly, parseTimeToMinutes } from "../../utils/appointmentRules";
import { useManilaAppointmentClock } from "../../hooks/useManilaAppointmentClock";
import { bookingCivilDate, isFutureManilaSlot, isWithinManilaBookingDateRange, manilaBookingDateBounds } from "../../utils/bookingSlotWindow";

interface BarberAvailability {
  dayOfWeek: number; // 0 = Sunday, 6 = Saturday
  isAvailable: boolean;
  startTime: string; // Format: "09:00"
  endTime: string; // Format: "18:00"
}

interface BarberData extends UserType {
  _id?: string;
  status?: string;
  availability?: BarberAvailability[];
}

interface PreviewOccupancy {
  explicitBarberId: string | null;
  legacyBarber: string | null;
  startMinutes: number;
  duration: number;
}

interface ResolvedOccupancy extends PreviewOccupancy {
  barberId: string;
}

interface TimeSlot {
  time: string;
  hour: number;
  minute: number;
  status: "available" | "limited" | "booked" | "closed" | "elapsed";
  barbersAvailable: number;
  totalBarbers: number;
}

// Do not infer an empty day from a response whose row dates are missing or contradictory.
function occupancyRowMatchesDate(row: Appointment, dateKey: string): boolean {
  if (!row || typeof row !== "object" || Array.isArray(row)) return false;
  const dates = [row.date, row.appointment_date].filter(value => value !== undefined);
  return dates.length > 0 && dates.every(value =>
    typeof value === "string" && value === dateKey && parseDateOnly(value) !== null
  ) && (isActiveAppointmentStatus(row.status) || isTerminalAppointmentStatus(row.status));
}

// A valid row must account for the occupied interval, not merely its date.
// SQL may serialize time with zero seconds, as also supported by BookingFlow.
function exactMinute(value: unknown): number | null {
  if (typeof value !== "string") return null;
  const normalized = /^\d{2}:\d{2}:00$/.test(value) ? value.slice(0, -3) : value;
  return parseTimeToMinutes(normalized);
}

function identity(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.trim() === value;
}

function normalizeActiveOccupancy(row: Appointment): PreviewOccupancy | null {
  const clocks = [row.time, row.appointment_time].filter(value => value !== undefined).map(exactMinute);
  const startMinutes = clocks[0];
  if (startMinutes === undefined || startMinutes === null || !clocks.every(value => value === startMinutes)) return null;

  const durations = [row.duration, row.service_duration].filter(value => value !== undefined);
  const duration = durations[0];
  if (typeof duration !== "number" || !Number.isFinite(duration) || duration <= 0 ||
      !Number.isFinite(startMinutes + duration) || !durations.every(value => value === duration)) return null;

  const ids = [row.barberId, row.barber_id].filter(value => value !== undefined);
  if (!ids.every(identity) || (ids.length > 1 && !ids.every(id => id === ids[0]))) return null;
  const explicitBarberId = ids[0] ?? null;
  if (row.barber !== undefined && !identity(row.barber)) return null;
  const legacyBarber = row.barber ?? null;
  if (explicitBarberId === null && legacyBarber === null) return null;
  return { explicitBarberId, legacyBarber, startMinutes, duration };
}

function rosterIdentity(row: { id?: unknown; _id?: unknown }): string | null {
  const ids = [row.id, row._id].filter(value => value !== undefined);
  if (!ids.length || !ids.every(identity) || !ids.every(id => id === ids[0])) return null;
  return ids[0] as string;
}

// Explicit IDs control. A legacy-only ID/name must resolve to exactly one
// loaded barber; contradictory or unresolvable references are not free time.
function resolveOccupancy(rows: PreviewOccupancy[], barbers: BarberData[]): ResolvedOccupancy[] | null {
  const resolved: ResolvedOccupancy[] = [];
  for (const row of rows) {
    const matches = row.legacyBarber === null ? [] : barbers.filter(barber =>
      barber.id === row.legacyBarber || barber.name === row.legacyBarber);
    let barberId = row.explicitBarberId;
    if (barberId !== null) {
      if (!barbers.some(barber => barber.id === barberId)) return null;
      if (row.legacyBarber !== null && barbers.some(barber => barber.id === row.legacyBarber && barber.id !== barberId)) return null;
      if (matches.length > 0 && !matches.some(barber => barber.id === barberId)) return null;
    } else {
      if (matches.length !== 1) return null;
      barberId = matches[0].id;
    }
    resolved.push({ ...row, barberId });
  }
  return resolved;
}

function isLoadedSchedule(value: unknown): value is BarberAvailability[] {
  if (!Array.isArray(value) || value.length === 0) return false;
  const seen = new Set<number>();
  const minutes = (time: unknown) => {
    if (typeof time !== "string") return NaN;
    const match = /^(\d{1,2}):(\d{2})(?::00)?$/.exec(time);
    if (!match || Number(match[1]) > 23 || Number(match[2]) > 59) return NaN;
    return Number(match[1]) * 60 + Number(match[2]);
  };
  return value.every(row => {
    if (!row || !Number.isInteger(row.dayOfWeek) || row.dayOfWeek < 0 || row.dayOfWeek > 6 ||
        seen.has(row.dayOfWeek) || typeof row.isAvailable !== "boolean") return false;
    seen.add(row.dayOfWeek);
    return !row.isAvailable || minutes(row.endTime) > minutes(row.startTime);
  });
}

export function RealTimeSlotAvailability() {
  const appointmentClock = useManilaAppointmentClock();
  const [selectedDate, setSelectedDate] = useState<Date | undefined>(() => manilaBookingDateBounds(new Date())?.today);
  const [selectedBarber, setSelectedBarber] = useState<string>("any");
  const [roster, setRoster] = useState<{
    status: "loading" | "ready" | "error"; request: number; rows: BarberData[];
  }>({ status: "loading", request: 0, rows: [] });
  const [occupancy, setOccupancy] = useState<{
    status: "idle" | "loading" | "ready" | "error"; dateKey: string | null; request: number; rows: PreviewOccupancy[];
  }>({ status: "idle", dateKey: null, request: 0, rows: [] });
  const [isLoading, setIsLoading] = useState(true);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const mounted = useRef(false);
  const mountGeneration = useRef(0);
  const rosterRequest = useRef(0);
  const occupancyRequest = useRef(0);
  const refreshRequest = useRef(0);
  const dateKey = bookingCivilDate(selectedDate);
  const selectionKey = useRef(dateKey);
  const selectionRevision = useRef(0);
  const selectedRevision = selectionRevision.current;
  const rosterStatus = roster.request === rosterRequest.current ? roster.status : "loading";
  const barbers = rosterStatus === "ready" ? roster.rows : [];
  const occupancyMatches = occupancy.dateKey === dateKey && occupancy.request === occupancyRequest.current;
  const inputsReady = rosterStatus === "ready" && dateKey !== null && occupancyMatches && occupancy.status === "ready";
  const resolvedOccupancy = inputsReady ? resolveOccupancy(occupancy.rows, barbers) : null;
  const availabilityReady = inputsReady && resolvedOccupancy !== null;
  const isFetchingAppointments = dateKey !== null && (!occupancyMatches || occupancy.status === "idle" || occupancy.status === "loading");
  const readUnavailable = rosterStatus === "error" || (occupancyMatches && occupancy.status === "error") ||
    (inputsReady && resolvedOccupancy === null);
  const appointments = resolvedOccupancy ?? [];

  const [lastClickTime, setLastClickTime] = useState(0);

  // Parse time string (HH:MM) to minutes from midnight
  const parseTime = (time: string): number => {
    const [hours, minutes] = time.split(':').map(Number);
    return hours * 60 + minutes;
  };

  // Format minutes from midnight to time string
  const formatTime = (minutes: number): string => {
    const hours = Math.floor(minutes / 60);
    const mins = minutes % 60;
    const isPM = hours >= 12;
    const displayHour = hours > 12 ? hours - 12 : hours === 0 ? 12 : hours;
    return `${displayHour}:${mins.toString().padStart(2, '0')} ${isPM ? 'PM' : 'AM'}`;
  };

  // Generate all possible time slots based on barbers' working hours for a specific date
  const generateDynamicTimeSlots = (date: Date): Omit<TimeSlot, 'status' | 'barbersAvailable' | 'totalBarbers'>[] => {
    const dayOfWeek = date.getDay();
    const slots = new Set<number>(); // Use minutes from midnight

    // Collect all unique time slots from all barbers for this day
    barbers.forEach(barber => {
      if (!barber.availability?.length) return;

      const dayAvailability = barber.availability.find(a => a.dayOfWeek === dayOfWeek);

      if (dayAvailability && dayAvailability.isAvailable) {
        const startMinutes = parseTime(dayAvailability.startTime);
        const endMinutes = parseTime(dayAvailability.endTime);

        // Generate 30-minute slots
        for (let time = startMinutes; time < endMinutes; time += 30) {
          slots.add(time);
        }
      }
    });

    // Convert to array and sort
    const sortedSlots = Array.from(slots).sort((a, b) => a - b);

    return sortedSlots.map(minutes => ({
      time: formatTime(minutes),
      hour: Math.floor(minutes / 60),
      minute: minutes % 60,
    }));
  };

  // Check if a specific barber is working at a given time slot
  const isBarberWorkingAtSlot = (barber: BarberData, slotMinutes: number, dayOfWeek: number): boolean => {
    if (!barber.availability?.length) return false;

    const dayAvailability = barber.availability.find(a => a.dayOfWeek === dayOfWeek);

    if (!dayAvailability || !dayAvailability.isAvailable) {
      return false;
    }

    const startMinutes = parseTime(dayAvailability.startTime);
    const endMinutes = parseTime(dayAvailability.endTime);

    return slotMinutes >= startMinutes && slotMinutes < endMinutes;
  };

  // Fetch barbers with their availability schedules.
  const fetchBarbers = async () => {
    if (!mounted.current) return null;
    const request = ++rosterRequest.current;
    const ownsRead = () => mounted.current && request === rosterRequest.current;
    setRoster({ status: "loading", request, rows: [] });
    try {
      const fetchedBarbers = await API.barbers.getAll();
      if (!ownsRead()) return null;
      if (!Array.isArray(fetchedBarbers) || !fetchedBarbers.every(row => row && typeof row === "object" && !Array.isArray(row))) {
        throw new Error("Invalid roster");
      }
      // Keep the existing roster eligibility interpretation; authority is not established by this preview.
      const activeBarbers = fetchedBarbers.filter(b => b.status === 'active' || b.isActive !== false);
      const seen = new Set<string>();
      const identifiedBarbers = activeBarbers.map(barber => {
        const id = rosterIdentity(barber);
        if (id === null || seen.has(id) || typeof barber.name !== "string" || barber.name.trim() === "") {
          throw new Error("Invalid or duplicate roster identity");
        }
        seen.add(id);
        return { ...barber, id };
      });
      const barbersWithAvailability: BarberData[] = await Promise.all(
        identifiedBarbers.map(async (barber) => {
          const availability = await API.barbers.getAvailability(barber.id);
          // The shared adapter may return explicit default rows. Keep those estimates,
          // but never invent missing hours when no usable rows were returned.
          if (!isLoadedSchedule(availability)) throw new Error("Schedule unavailable");
          return { ...barber, availability };
        })
      );
      if (!ownsRead()) return null;
      setRoster({ status: "ready", request, rows: barbersWithAvailability });
      return barbersWithAvailability;
    } catch {
      if (ownsRead()) setRoster({ status: "error", request, rows: [] });
      return null;
    }
  };

  // Use only the response for the currently selected calendar day/read.
  const fetchAppointments = async (date: Date) => {
    const key = bookingCivilDate(date);
    if (!mounted.current || key === null || selectionKey.current !== key ||
        selectionRevision.current !== selectedRevision) return null;
    const request = ++occupancyRequest.current;
    setOccupancy({ status: "loading", dateKey: key, request, rows: [] });
    const ownsRead = () => mounted.current && request === occupancyRequest.current &&
      selectionKey.current === key && selectionRevision.current === selectedRevision;
    try {
      const allAppointments = await API.appointments.getAll({ dateFrom: key, dateTo: key });
      if (!ownsRead()) return null;
      if (!Array.isArray(allAppointments) || !allAppointments.every(appointment => occupancyRowMatchesDate(appointment, key))) {
        throw new Error("Invalid occupancy response");
      }
      // Every non-terminal appointment reserves time, as in the existing conflict interpretation.
      const relevantAppointments: PreviewOccupancy[] = [];
      for (const appointment of allAppointments) {
        if (!isActiveAppointmentStatus(appointment.status)) continue;
        const normalized = normalizeActiveOccupancy(appointment);
        if (normalized === null) throw new Error("Unusable active occupancy");
        relevantAppointments.push(normalized);
      }
      if (!ownsRead()) return null;
      setOccupancy({ status: "ready", dateKey: key, request, rows: relevantAppointments });
      return relevantAppointments;
    } catch {
      if (ownsRead()) setOccupancy({ status: "error", dateKey: key, request, rows: [] });
      return null;
    }
  };

  // Calculate slot availability based on barbers' schedules and appointments
  const calculateSlotAvailability = () => {
    if (!selectedDate || !availabilityReady) return [];

    const baseSlots = generateDynamicTimeSlots(selectedDate);
    const dayOfWeek = selectedDate.getDay();

    return baseSlots.map(slot => {
      if (!isWithinManilaBookingDateRange(selectedDate, new Date(appointmentClock)) || dayOfWeek === 0) {
        return { ...slot, status: "closed" as const, barbersAvailable: 0, totalBarbers: 0 };
      }
      if (!isFutureManilaSlot(selectedDate, slot.time, new Date(appointmentClock))) {
        return { ...slot, status: "elapsed" as const, barbersAvailable: 0, totalBarbers: 0 };
      }
      const slotMinutes = slot.hour * 60 + slot.minute;

      // Determine which barbers are working at this time
      let workingBarbers = barbers;

      // Filter by selected barber if specified
      if (selectedBarber !== "any") {
        workingBarbers = barbers.filter(b => (b.id || b._id) === selectedBarber);
      }

      // Filter barbers who are actually working at this time slot
      const availableAtSlot = workingBarbers.filter(b =>
        isBarberWorkingAtSlot(b, slotMinutes, dayOfWeek)
      );

      const totalBarbers = availableAtSlot.length;

      if (totalBarbers === 0) {
        // No barbers working at this time - mark as closed
        return {
          ...slot,
          status: 'closed' as const,
          barbersAvailable: 0,
          totalBarbers: 0,
        };
      }

      // Count distinct occupied barbers, not appointment rows: two overlapping
      // records for one barber never consume another barber's estimated opening.
      const busyBarberIds = new Set<string>();
      for (const appointment of appointments) {
        if (!availableAtSlot.some(barber => barber.id === appointment.barberId)) continue;
        const slotEndMinutes = slotMinutes + 30;
        if (appointment.startMinutes < slotEndMinutes &&
            appointment.startMinutes + appointment.duration > slotMinutes) {
          busyBarberIds.add(appointment.barberId);
        }
      }
      const barbersAvailable = Math.max(0, totalBarbers - busyBarberIds.size);

      let status: "available" | "limited" | "booked" | "closed" | "elapsed";
      if (barbersAvailable === 0) {
        status = "booked";
      } else if (barbersAvailable === 1) {
        status = "limited";
      } else {
        status = "available";
      }

      return {
        ...slot,
        status,
        barbersAvailable,
        totalBarbers,
      };
    });
  };

  // Check if selected barber is working on selected date
  const isSelectedBarberWorkingToday = (): boolean => {
    if (!selectedDate || selectedBarber === "any") return true;

    const dayOfWeek = selectedDate.getDay();
    const barber = barbers.find(b => (b.id || b._id) === selectedBarber);

    if (!barber) return false;

    if (!barber.availability?.length) return false;

    const dayAvailability = barber.availability.find(a => a.dayOfWeek === dayOfWeek);
    return dayAvailability?.isAvailable || false;
  };

  // Get working barbers for selected date
  const getWorkingBarbersCount = (): number => {
    if (!selectedDate) return 0;

    const dayOfWeek = selectedDate.getDay();
    return barbers.filter(barber => {
      if (!barber.availability?.length) return false;

      const dayAvailability = barber.availability.find(a => a.dayOfWeek === dayOfWeek);
      return dayAvailability?.isAvailable || false;
    }).length;
  };

  // Load the roster once and retire all reads on unmount.
  useEffect(() => {
    mounted.current = true;
    const generation = ++mountGeneration.current;
    const loadRoster = async () => {
      await fetchBarbers();
      if (mounted.current && generation === mountGeneration.current) setIsLoading(false);
    };
    void loadRoster();
    return () => {
      mounted.current = false;
      mountGeneration.current++;
      rosterRequest.current++;
      occupancyRequest.current++;
      refreshRequest.current++;
    };
  }, []);

  // The occupancy request follows the selected day independently of roster loading.
  useEffect(() => {
    if (selectedDate) void fetchAppointments(selectedDate);
  }, [selectedDate]);

  // Derive on the same render as the clock and current read; no stale enabled slot state.
  const timeSlots = calculateSlotAvailability();

  const handleRefresh = async () => {
    if (!mounted.current || !dateKey || selectionKey.current !== dateKey || selectionRevision.current !== selectedRevision) return;
    const request = ++refreshRequest.current;
    const expectedKey = dateKey;
    setIsRefreshing(true);
    const rosterRead = fetchBarbers();
    const expectedRoster = rosterRequest.current;
    const occupancyRead = selectedDate ? fetchAppointments(selectedDate) : Promise.resolve(null);
    const expectedOccupancy = occupancyRequest.current;
    const [loadedRoster, loadedOccupancy] = await Promise.all([rosterRead, occupancyRead]);
    if (!mounted.current || request !== refreshRequest.current) return;
    setIsRefreshing(false);
    if (selectionKey.current !== expectedKey || selectionRevision.current !== selectedRevision ||
        rosterRequest.current !== expectedRoster || occupancyRequest.current !== expectedOccupancy) return;
    if (loadedRoster !== null && loadedOccupancy !== null && resolveOccupancy(loadedOccupancy, loadedRoster) !== null) {
      toast.success("Schedule preview updated");
    }
    else toast.error("Availability preview could not be updated. Please retry.");
  };

  // Handle date selection with double-click prevention
  const handleDateSelect = (date: Date | undefined) => {
    if (!mounted.current || selectionKey.current !== dateKey || selectionRevision.current !== selectedRevision) return;
    const now = Date.now();
    if (date && !isWithinManilaBookingDateRange(date, new Date(now))) return;

    // Prevent double-click (ignore clicks within 300ms)
    if (now - lastClickTime < 300) {
      return;
    }

    setLastClickTime(now);

    // If clicking the same date, keep it selected (don't toggle to undefined)
    if (date && selectedDate &&
      date.getDate() === selectedDate.getDate() &&
      date.getMonth() === selectedDate.getMonth() &&
      date.getFullYear() === selectedDate.getFullYear()) {
      return; // Don't change selection
    }

    const key = bookingCivilDate(date);
    selectionKey.current = key;
    selectionRevision.current++;
    refreshRequest.current++;
    setIsRefreshing(false);
    const request = ++occupancyRequest.current;
    setOccupancy({ status: key === null ? "idle" : "loading", dateKey: key, request, rows: [] });
    setSelectedDate(date);
  };

  const getSlotColor = (status: string) => {
    switch (status) {
      case "available":
        return "bg-green-50 text-green-700 border-green-300";
      case "limited":
        return "bg-orange-50 text-orange-700 border-orange-300";
      case "booked":
        return "bg-gray-50 text-gray-400 border-gray-200 opacity-60";
      case "closed":
      case "elapsed":
        return "bg-red-50 text-red-400 border-red-200 opacity-50";
      default:
        return "bg-gray-100 text-gray-500 border-gray-300";
    }
  };

  const getSlotIcon = (status: string) => {
    switch (status) {
      case "available":
        return "●";
      case "limited":
        return "◐";
      case "booked":
        return "○";
      case "closed":
      case "elapsed":
        return "✕";
      default:
        return "○";
    }
  };

  // Group slots by time period
  const groupSlotsByPeriod = () => {
    const morning = timeSlots.filter(slot => slot.hour >= 0 && slot.hour < 12);
    const afternoon = timeSlots.filter(slot => slot.hour >= 12 && slot.hour < 17);
    const evening = timeSlots.filter(slot => slot.hour >= 17);

    return { morning, afternoon, evening };
  };

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-12">
        <div className="text-center">
          <Loader2 className="w-8 h-8 animate-spin text-[#DB9D47] mx-auto mb-3" />
          <p className="text-[#87765E]">Loading availability...</p>
        </div>
      </div>
    );
  }

  const { morning, afternoon, evening } = groupSlotsByPeriod();
  const workingBarbersCount = getWorkingBarbersCount();
  const selectedBarberWorkingToday = isSelectedBarberWorkingToday();

  return (
    <div className="space-y-6">
      {/* Header Card */}
      <Card className="border-[none] bg-gradient-to-br from-[#FBF7EF] to-white">
        <CardHeader>
          <div className="flex items-center justify-between">
            <div>
              <CardTitle className="text-2xl text-[#5C4A3A]">
                Schedule Availability Preview
              </CardTitle>
              <CardDescription className="text-[#87765E]">
                Schedule estimates from loaded data, not confirmed availability. Confirm through Book.
              </CardDescription>
            </div>
            <Button
              variant="outline"
              size="sm"
              onClick={handleRefresh}
              disabled={isRefreshing || !dateKey}
              className="border-[#E8DCC8] text-[#5C4A3A] hover:bg-[#FBF7EF]"
            >
              <RefreshCw className={`w-4 h-4 mr-2 ${isRefreshing ? 'animate-spin' : ''}`} />
              Refresh
            </Button>
          </div>
        </CardHeader>
      </Card>



      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        {/* Left Sidebar - Calendar & Filters */}
        <div className="lg:col-span-1 space-y-4">
          <Card className="border-[#E8DCC8]">
            <CardHeader className="pb-3">
              <CardTitle className="text-lg text-[#5C4A3A]">
                Select Date
              </CardTitle>
              <CardDescription className="text-[#87765E]">
                Choose your preferred appointment date
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="flex justify-center py-4">
                <Calendar
                  mode="single"
                  selected={selectedDate}
                  onSelect={handleDateSelect}
                  className="rounded-md border border-[#E8DCC8] bg-white scale-110 p-4"
                  disabled={(date) => {
                    return !isWithinManilaBookingDateRange(date, new Date(appointmentClock));
                  }}
                />
              </div>
              <div className="pt-4">
                <label className="text-sm text-[#5C4A3A] mb-2 block">
                  Filter by Barber
                </label>
                <Select
                  value={selectedBarber}
                  onValueChange={setSelectedBarber}
                >
                  <SelectTrigger aria-label="Filter by barber" className="border-[#E8DCC8]">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="any">
                      Any listed barber ({rosterStatus === "ready" ? barbers.length : "—"})
                    </SelectItem>
                    {barbers.map(barber => {
                      const isWorking = selectedDate && isBarberWorkingAtSlot(
                        barber,
                        9 * 60, // Just check if working at all on this day
                        selectedDate.getDay()
                      );

                      return (
                        <SelectItem key={barber.id || barber._id} value={barber.id || barber._id || ''}>
                          <div className="flex items-center justify-between w-full">
                            <span>{barber.name}</span>
                            {selectedDate && availabilityReady && (
                              <Badge
                                variant={isWorking ? "default" : "secondary"}
                                className={`ml-2 text-xs ${isWorking
                                  ? 'bg-green-100 text-green-700'
                                  : 'bg-gray-100 text-gray-500'
                                  }`}
                              >
                                {isWorking ? '9 AM listed' : 'Not listed at 9 AM'}
                              </Badge>
                            )}
                          </div>
                        </SelectItem>
                      );
                    })}
                  </SelectContent>
                </Select>
              </div>
            </CardContent>
          </Card>

          {/* Legend Card */}
          <Card className="border-[#E8DCC8] bg-[#FBF7EF]">
            <CardHeader className="pb-3">
              <CardTitle className="text-sm text-[#5C4A3A]">
                Availability Legend
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-3">
              <div className="flex items-center gap-3">
                <div className="w-4 h-4 rounded-full bg-green-500 flex-shrink-0"></div>
                <div>
                  <p className="text-sm text-[#5C4A3A]">
                    Available
                  </p>
                  <p className="text-xs text-[#87765E]">
                    Estimated 2+ listed barbers open
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <div className="w-4 h-4 rounded-full bg-orange-500 flex-shrink-0"></div>
                <div>
                  <p className="text-sm text-[#5C4A3A]">
                    Limited
                  </p>
                  <p className="text-xs text-[#87765E]">
                    Estimated 1 listed barber open
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <div className="w-4 h-4 rounded-full bg-gray-400 flex-shrink-0"></div>
                <div>
                  <p className="text-sm text-[#5C4A3A]">
                    Estimated Busy
                  </p>
                  <p className="text-xs text-[#87765E]">
                    Estimated no listed barber open
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <div className="w-4 h-4 rounded-full bg-red-400 flex-shrink-0"></div>
                <div>
                  <p className="text-sm text-[#5C4A3A]">
                    Closed
                  </p>
                  <p className="text-xs text-[#87765E]">
                    No listed working hours at this time
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>

          {/* Quick Stats */}
          <Card className="border-[#E8DCC8] bg-gradient-to-br from-[#DB9D47]/10 to-transparent">
            <CardContent className="pt-6">
              <div className="text-center space-y-3">
                <div>
                  <div className="text-3xl text-[#DB9D47] mb-1">
                    {availabilityReady ? timeSlots.filter(s => s.status === "available").length : "—"}
                  </div>
                  <p className="text-sm text-[#87765E]">
                    Estimated Open Slots
                  </p>
                </div>
                <div className="h-px bg-[#E8DCC8]" />
                <div>
                  <div className="text-2xl text-orange-600 mb-1">
                    {availabilityReady ? timeSlots.filter(s => s.status === "limited").length : "—"}
                  </div>
                  <p className="text-sm text-[#87765E]">
                    Estimated Limited Slots
                  </p>
                </div>
              </div>
            </CardContent>
          </Card>
        </div>

        {/* Right Content - Time Slots Grid */}
        <div className="lg:col-span-2">
          <Card className="border-[#E8DCC8]">
            <CardHeader>
              <div className="flex items-center justify-between">
                <div>
                  <CardTitle className="text-xl text-[#5C4A3A]">
                    {selectedDate?.toLocaleDateString("en-US", {
                      weekday: "long",
                      year: "numeric",
                      month: "long",
                      day: "numeric",
                    })}
                  </CardTitle>
                  <CardDescription className="text-[#87765E] mt-1">
                    {!dateKey
                      ? "Select a date for the schedule preview"
                      : readUnavailable
                        ? "Availability preview is unavailable"
                        : !availabilityReady
                          ? "Loading schedule preview"
                          : timeSlots.length > 0
                            ? "Estimated time slots; confirm through Book"
                            : "No estimated time slots in the loaded data"}
                  </CardDescription>
                </div>
              </div>
            </CardHeader>
            <CardContent>
              {!dateKey ? (
                <p className="text-center py-12 text-[#87765E]">Select a date for the schedule preview.</p>
              ) : readUnavailable ? (
                <div className="text-center py-12" role="alert">
                  <p className="text-[#5C4A3A] font-medium">Availability could not be loaded.</p>
                  <p className="text-sm text-[#87765E]">No open or busy slots can be inferred from a failed read.</p>
                  <p className="text-sm text-[#87765E]">Incomplete or contradictory schedule or booking details also make this preview unavailable.</p>
                  <Button variant="outline" onClick={handleRefresh} disabled={isRefreshing} className="mt-3">Retry</Button>
                </div>
              ) : isFetchingAppointments || rosterStatus === "loading" ? (
                <div className="flex items-center justify-center py-12">
                  <div className="text-center">
                    <Loader2 className="w-8 h-8 animate-spin text-[#DB9D47] mx-auto mb-3" />
                    <p className="text-[#87765E]">Updating availability...</p>
                  </div>
                </div>
              ) : barbers.length === 0 ? (
                <div className="text-center py-12 bg-red-50 rounded-lg border-2 border-red-200">
                  <User className="w-12 h-12 mx-auto text-red-400 mb-3" />
                  <p className="text-red-900 font-medium mb-1">
                    No barbers in the loaded list
                  </p>
                  <p className="text-sm text-red-700">
                    Please contact the shop administrator
                  </p>
                </div>
              ) : timeSlots.length === 0 ? (
                <div className="text-center py-12 bg-orange-50 rounded-lg border-2 border-orange-200">
                  <Clock className="w-12 h-12 mx-auto text-orange-400 mb-3" />
                  <p role="status" className="text-orange-900 font-medium mb-1">
                    No estimated time slots
                  </p>
                  <p className="text-sm text-orange-700 mt-2">
                    {selectedBarber !== "any" && !selectedBarberWorkingToday
                      ? 'No working hours listed for the selected barber on this day'
                      : workingBarbersCount === 0
                        ? 'No working hours listed for this day'
                        : 'No estimated slots from the loaded schedules'}
                  </p>
                  {selectedBarber !== "any" ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => setSelectedBarber("any")}
                      className="mt-4 border-orange-300 text-orange-700 hover:bg-orange-100"
                    >
                      View All Barbers
                    </Button>
                  ) : (
                    <p className="mt-4 text-sm text-orange-700">
                      Choose another date using the calendar.
                    </p>
                  )}
                </div>
              ) : (
                <>
                  {/* Morning Slots */}
                  {morning.length > 0 && (
                    <div className="mb-6">
                      <div className="flex items-center gap-2 mb-3">
                        <div className="h-px flex-1 bg-[#E8DCC8]"></div>
                        <span className="text-sm text-[#87765E] px-2">
                          Morning ({morning[0]?.time} - {morning[morning.length - 1]?.time})
                        </span>
                        <div className="h-px flex-1 bg-[#E8DCC8]"></div>
                      </div>
                      <div role="list" aria-label="Morning schedule estimates" className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                        {morning.map((slot, index) => (
                          <div
                            key={index}
                            role="listitem"
                            className={`h-auto py-4 px-3 flex flex-col items-center gap-2 border-2 rounded-lg text-sm font-semibold ${selectedBarber !== "any" && (slot.status === "available" || slot.status === "limited")
                              ? "bg-green-50 text-green-700 border-green-300"
                              : getSlotColor(slot.status)
                              }`}
                          >
                            <div className="flex items-center gap-1.5">
                              <Clock aria-hidden="true" className="w-4 h-4" />
                              <span aria-hidden="true" className="text-xs opacity-70">
                                {getSlotIcon(slot.status)}
                              </span>
                            </div>
                            <span className="text-sm font-medium">
                              {slot.time}
                            </span>
                            {slot.status === "available" || slot.status === "limited" ? (
                              <div className="flex items-center gap-1 text-xs opacity-80">
                                <User aria-hidden="true" className="w-3 h-3" />
                                <span className="sr-only">{slot.status === "limited" ? "Limited estimate: " : "Open estimate: "}</span>
                                <span>{slot.barbersAvailable}/{slot.totalBarbers}</span>
                                <span className="sr-only"> estimated barbers available</span>
                              </div>
                            ) : slot.status === "booked" ? (
                              <span className="text-xs opacity-60">
                                Full
                              </span>
                            ) : (
                              <span className="text-xs opacity-60">
                                {slot.status === "elapsed" ? "Elapsed" : "Closed"}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Afternoon Slots */}
                  {afternoon.length > 0 && (
                    <div className="mb-6">
                      <div className="flex items-center gap-2 mb-3">
                        <div className="h-px flex-1 bg-[#E8DCC8]"></div>
                        <span className="text-sm text-[#87765E] px-2">
                          Afternoon ({afternoon[0]?.time} - {afternoon[afternoon.length - 1]?.time})
                        </span>
                        <div className="h-px flex-1 bg-[#E8DCC8]"></div>
                      </div>
                      <div role="list" aria-label="Afternoon schedule estimates" className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                        {afternoon.map((slot, index) => (
                          <div
                            key={index}
                            role="listitem"
                            className={`h-auto py-4 px-3 flex flex-col items-center gap-2 border-2 rounded-lg text-sm font-semibold ${selectedBarber !== "any" && (slot.status === "available" || slot.status === "limited")
                              ? "bg-green-50 text-green-700 border-green-300"
                              : getSlotColor(slot.status)
                              }`}
                          >
                            <div className="flex items-center gap-1.5">
                              <Clock aria-hidden="true" className="w-4 h-4" />
                              <span aria-hidden="true" className="text-xs opacity-70">
                                {getSlotIcon(slot.status)}
                              </span>
                            </div>
                            <span className="text-sm font-medium">
                              {slot.time}
                            </span>
                            {slot.status === "available" || slot.status === "limited" ? (
                              <div className="flex items-center gap-1 text-xs opacity-80">
                                <User aria-hidden="true" className="w-3 h-3" />
                                <span className="sr-only">{slot.status === "limited" ? "Limited estimate: " : "Open estimate: "}</span>
                                <span>{slot.barbersAvailable}/{slot.totalBarbers}</span>
                                <span className="sr-only"> estimated barbers available</span>
                              </div>
                            ) : slot.status === "booked" ? (
                              <span className="text-xs opacity-60">
                                Full
                              </span>
                            ) : (
                              <span className="text-xs opacity-60">
                                {slot.status === "elapsed" ? "Elapsed" : "Closed"}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}

                  {/* Evening Slots */}
                  {evening.length > 0 && (
                    <div>
                      <div className="flex items-center gap-2 mb-3">
                        <div className="h-px flex-1 bg-[#E8DCC8]"></div>
                        <span className="text-sm text-[#87765E] px-2">
                          Evening ({evening[0]?.time} - {evening[evening.length - 1]?.time})
                        </span>
                        <div className="h-px flex-1 bg-[#E8DCC8]"></div>
                      </div>
                      <div role="list" aria-label="Evening schedule estimates" className="grid grid-cols-2 sm:grid-cols-3 md:grid-cols-4 gap-3">
                        {evening.map((slot, index) => (
                          <div
                            key={index}
                            role="listitem"
                            className={`h-auto py-4 px-3 flex flex-col items-center gap-2 border-2 rounded-lg text-sm font-semibold ${selectedBarber !== "any" && (slot.status === "available" || slot.status === "limited")
                              ? "bg-green-50 text-green-700 border-green-300"
                              : getSlotColor(slot.status)
                              }`}
                          >
                            <div className="flex items-center gap-1.5">
                              <Clock aria-hidden="true" className="w-4 h-4" />
                              <span aria-hidden="true" className="text-xs opacity-70">
                                {getSlotIcon(slot.status)}
                              </span>
                            </div>
                            <span className="text-sm font-medium">
                              {slot.time}
                            </span>
                            {slot.status === "available" || slot.status === "limited" ? (
                              <div className="flex items-center gap-1 text-xs opacity-80">
                                <User aria-hidden="true" className="w-3 h-3" />
                                <span className="sr-only">{slot.status === "limited" ? "Limited estimate: " : "Open estimate: "}</span>
                                <span>{slot.barbersAvailable}/{slot.totalBarbers}</span>
                                <span className="sr-only"> estimated barbers available</span>
                              </div>
                            ) : slot.status === "booked" ? (
                              <span className="text-xs opacity-60">
                                Full
                              </span>
                            ) : (
                              <span className="text-xs opacity-60">
                                {slot.status === "elapsed" ? "Elapsed" : "Closed"}
                              </span>
                            )}
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </>
              )}
            </CardContent>
          </Card>
        </div>
      </div>
    </div>
  );
}
