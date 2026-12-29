import { useState } from "react";
import { Badge } from "../../components/ui/badge";
import { User, CalendarDays, CreditCard, TrendingUp } from "lucide-react";
import { Button } from "../../components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "../../components/ui/dialog";
import { Separator } from "../../components/ui/separator";
import type { Appointment } from "../../types/domain";
import { AppointmentCalendar } from "../booking/AppointmentCalendar";

interface BarberScheduleCalendarProps {
  appointments: Appointment[];
  barberName: string;
}

// The appointed price and deposit fields describe recorded amounts, not
// evidence of funds received. App's downPaymentPaid/remainingBalance and
// default UI paymentStatus are derived projections, not payment receipts.
function calendarRecordedAmount(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value < 0) return "Not recorded";
  const cents = Math.round(value * 100);
  if (!Number.isSafeInteger(cents) || value !== cents / 100) return "Not recorded";
  return "₱" + (cents / 100).toFixed(2);
}

function calendarPaymentReadout(appointment: Appointment | null) {
  const recordedStatus: unknown = appointment?.payment_status;
  const displayStatus: unknown = appointment?.paymentStatus;
  let status = "Not recorded";
  let expectedDisplay: string | null = null;
  switch (recordedStatus) {
    case "pending": status = "Pending (recorded)"; expectedDisplay = "pending"; break;
    case "partial": status = "Partial (recorded)"; expectedDisplay = "pending"; break;
    case "paid": status = "Paid (recorded)"; expectedDisplay = "verified"; break;
    case "verified": status = "Verified (recorded)"; expectedDisplay = "verified"; break;
    case "refunded": status = "Refunded (recorded)"; expectedDisplay = "rejected"; break;
    case "rejected": status = "Rejected (recorded)"; expectedDisplay = "rejected"; break;
    default:
      if (recordedStatus !== undefined && recordedStatus !== null) status = "Unrecognized status";
  }
  if (expectedDisplay !== null && displayStatus !== undefined &&
      displayStatus !== recordedStatus && displayStatus !== expectedDisplay) {
    status = "Inconsistent status";
  }
  return {
    total: calendarRecordedAmount(appointment?.total_amount),
    deposit: calendarRecordedAmount(appointment?.down_payment),
    balance: calendarRecordedAmount(appointment?.remaining_amount),
    status,
  };
}

export function BarberScheduleCalendar({ appointments, barberName }: BarberScheduleCalendarProps) {
  const [selectedAppointment, setSelectedAppointment] = useState<Appointment | null>(null);
  const [isDetailsOpen, setIsDetailsOpen] = useState(false);
  const paymentReadout = calendarPaymentReadout(selectedAppointment);

  return (
    <>
      <AppointmentCalendar
        appointments={appointments}
        viewMode="all"
        onEventClick={(apt) => {
          setSelectedAppointment(apt);
          setIsDetailsOpen(true);
        }}
      />

      {/* Appointment Details Dialog */}
      <Dialog open={isDetailsOpen} onOpenChange={setIsDetailsOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle className="text-[#5C4A3A]">Appointment Details</DialogTitle>
            <DialogDescription className="text-[#87765E]">
              Full information about this appointment
            </DialogDescription>
          </DialogHeader>

          {selectedAppointment && (
            <div className="space-y-4 py-4">
              {/* Status Badge */}
              <div className="flex items-center justify-between">
                <span className="text-sm text-[#87765E]">Status</span>
                <Badge
                  className={`${selectedAppointment.status === 'upcoming' || selectedAppointment.status === 'completed'
                      ? 'bg-[#DB9D47] hover:bg-[#C88A3A]'
                      : selectedAppointment.status === 'cancelled'
                        ? 'bg-red-500 hover:bg-red-600'
                        : 'bg-orange-500 hover:bg-orange-600'
                    } text-white capitalize`}
                >
                  {selectedAppointment.status}
                </Badge>
              </div>

              <Separator className="bg-[#E8DCC8]" />

              {/* Customer Information */}
              <div className="space-y-3">
                <h4 className="text-sm font-medium text-[#5C4A3A] flex items-center gap-2">
                  <User className="w-4 h-4 text-[#DB9D47]" />
                  Customer Information
                </h4>
                <div className="grid grid-cols-2 gap-3 pl-6">
                  <div>
                    <p className="text-xs text-[#87765E]">Name</p>
                    <p className="text-sm text-[#5C4A3A]">{selectedAppointment.customerName || 'N/A'}</p>
                  </div>
                </div>
              </div>

              <Separator className="bg-[#E8DCC8]" />

              {/* Appointment Details */}
              <div className="space-y-3">
                <h4 className="text-sm font-medium text-[#5C4A3A] flex items-center gap-2">
                  <CalendarDays className="w-4 h-4 text-[#DB9D47]" />
                  Appointment Details
                </h4>
                <div className="grid grid-cols-2 gap-3 pl-6">
                  <div>
                    <p className="text-xs text-[#87765E]">Service</p>
                    <p className="text-sm text-[#5C4A3A]">{selectedAppointment.service}</p>
                  </div>
                  <div>
                    <p className="text-xs text-[#87765E]">Barber</p>
                    <p className="text-sm text-[#5C4A3A]">{selectedAppointment.barber}</p>
                  </div>
                  <div>
                    <p className="text-xs text-[#87765E]">Date</p>
                    <p className="text-sm text-[#5C4A3A]">
                      {new Date(selectedAppointment.date).toLocaleDateString('en-US', {
                        weekday: 'short',
                        month: 'short',
                        day: 'numeric',
                        year: 'numeric'
                      })}
                    </p>
                  </div>
                  <div>
                    <p className="text-xs text-[#87765E]">Time</p>
                    <p className="text-sm text-[#5C4A3A]">{selectedAppointment.time}</p>
                  </div>
                </div>
              </div>

              <Separator className="bg-[#E8DCC8]" />

              {/* Payment Information */}
              <div className="space-y-3">
                <h4 className="text-sm font-medium text-[#5C4A3A] flex items-center gap-2">
                  <CreditCard className="w-4 h-4 text-[#DB9D47]" />
                  Payment Information
                </h4>
                <div className="grid grid-cols-2 gap-3 pl-6">
                  <div>
                    <p className="text-xs text-[#87765E]">Recorded total price</p>
                    <p className="text-sm text-[#5C4A3A]">{paymentReadout.total}</p>
                  </div>
                  <div>
                    <p className="text-xs text-[#87765E]">Requested deposit (recorded)</p>
                    <p className="text-sm text-[#5C4A3A]">{paymentReadout.deposit}</p>
                  </div>
                  <div>
                    <p className="text-xs text-[#87765E]">Scheduled balance (recorded)</p>
                    <p className="text-sm text-[#5C4A3A]">{paymentReadout.balance}</p>
                  </div>
                  <div>
                    <p className="text-xs text-[#87765E]">Payment status (recorded)</p>
                    <Badge variant="outline" className="text-[#5C4A3A] border-[#E8DCC8] text-xs">
                      {paymentReadout.status}
                    </Badge>
                  </div>
                </div>
                <p className="text-xs text-[#87765E] pl-6">
                  These are recorded amounts and status, not confirmation of funds received, refunded, or settled.
                </p>
              </div>

              {/* Loyalty Points */}
              {selectedAppointment.loyaltyPointsEarned && (
                <>
                  <Separator className="bg-[#E8DCC8]" />
                  <div className="space-y-3">
                    <h4 className="text-sm font-medium text-[#5C4A3A] flex items-center gap-2">
                      <TrendingUp className="w-4 h-4 text-[#DB9D47]" />
                      Loyalty Points
                    </h4>
                    <div className="pl-6">
                      <p className="text-xs text-[#87765E]">Points Earned</p>
                      <p className="text-sm text-[#DB9D47] font-medium">
                        {selectedAppointment.loyaltyPointsEarned} points
                      </p>
                    </div>
                  </div>
                </>
              )}

              {/* Payment Proof Image */}
              {selectedAppointment.paymentProof && (
                <>
                  <Separator className="bg-[#E8DCC8]" />
                  <div className="space-y-3">
                    <h4 className="text-sm font-medium text-[#5C4A3A]">Payment Proof</h4>
                    <div className="rounded-lg overflow-hidden border border-[#E8DCC8]">
                      <img
                        src={selectedAppointment.paymentProof}
                        alt="Payment Proof"
                        className="w-full h-auto max-h-[300px] object-contain bg-white"
                      />
                    </div>
                  </div>
                </>
              )}

              {/* Action Buttons */}
              <div className="flex gap-2 pt-4">
                <Button
                  variant="outline"
                  onClick={() => setIsDetailsOpen(false)}
                  className="flex-1 border-[#E8DCC8] text-[#5C4A3A] hover:bg-[#FBF7EF]"
                >
                  Close
                </Button>
              </div>
            </div>
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}
