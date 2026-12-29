import { useState, useEffect } from "react";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "../../components/ui/card";
import { Button } from "../../components/ui/button";
import { Input } from "../../components/ui/input";
import { Label } from "../../components/ui/label";
import { Switch } from "../../components/ui/switch";
import { Separator } from "../../components/ui/separator";
import { Clock, Download, Upload, Save, Database, Server } from "lucide-react";
import { toast } from "sonner";
import API from "../../services/api.service";
import { ImageUploadTest } from "../../devtools/ImageUploadTest";
import { Alert, AlertDescription } from "../../components/ui/alert";

export function SystemSettings() {
  const [settings, setSettings] = useState({
    openTime: "09:00",
    closeTime: "18:00",
    loyaltyPointsPerVisit: 10,
    pointsPerDollar: 1,
    cancellationDays: 2,
    downPaymentPercentage: 50,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [isSaving, setIsSaving] = useState(false);
  const [isConnected, setIsConnected] = useState(false);

  // Fetch settings from database on mount
  useEffect(() => {
    const fetchSettings = async () => {
      try {
        setIsLoading(true);
        const data = await API.settings.get();
        if (data) {
          setSettings({
            openTime: data.businessHours?.openTime || "09:00",
            closeTime: data.businessHours?.closeTime || "18:00",
            loyaltyPointsPerVisit: data.loyaltySettings?.pointsPerVisit || 10,
            pointsPerDollar: data.loyaltySettings?.pointsPerDollar || 1,
            cancellationDays: data.bookingPolicies?.cancellationNoticeDays || 2,
            downPaymentPercentage: data.bookingPolicies?.downPaymentPercentage || 50,
          });
          setIsConnected(true);
        }
      } catch (error) {
        // Silently handle - settings endpoint is optional

        setIsConnected(false);
      } finally {
        setIsLoading(false);
      }
    };
    fetchSettings();
  }, []);

  const handleSave = async () => {
    try {
      setIsSaving(true);
      await API.settings.update({
        businessHours: {
          openTime: settings.openTime,
          closeTime: settings.closeTime,
        },
        loyaltySettings: {
          pointsPerVisit: settings.loyaltyPointsPerVisit,
          pointsPerDollar: settings.pointsPerDollar,
        },
        bookingPolicies: {
          cancellationNoticeDays: settings.cancellationDays,
          downPaymentPercentage: settings.downPaymentPercentage,
        },
      });
      setIsConnected(true); // Mark as connected after successful save
      toast.success("Settings saved to database successfully!");
    } catch (error) {
      console.error('Error saving settings:', error);
      setIsConnected(false);
      toast.error("Failed to save settings to database");
    } finally {
      setIsSaving(false);
    }
  };

  const handleRestoreBackup = async (e: React.ChangeEvent<HTMLInputElement>) => {
    // Restore logic using ZipReader could be added here, but for now we'll reset
    // since restoring an entire normalized relational DB requires server integration.
    e.target.value = "";
    toast.error("Database Restoration requires Admin CLI currently. Please un-zip your files manually and import them onto the SQL Console.", { duration: 6000 });
  };

  return (
    <div className="space-y-6">


      {/* Working Hours */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Clock className="w-5 h-5" />
            <div>
              <CardTitle>Working Hours</CardTitle>
              <CardDescription>
                Configure shop operating hours
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <div className="space-y-2">
              <Label htmlFor="openTime">Opening Time</Label>
              <Input
                id="openTime"
                type="time"
                value={settings.openTime}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    openTime: e.target.value,
                  })
                }
              />
            </div>
            <div className="space-y-2">
              <Label htmlFor="closeTime">Closing Time</Label>
              <Input
                id="closeTime"
                type="time"
                value={settings.closeTime}
                onChange={(e) =>
                  setSettings({
                    ...settings,
                    closeTime: e.target.value,
                  })
                }
              />
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Booking Policies */}
      <Card>
        <CardHeader>
          <CardTitle>Booking Policies</CardTitle>
          <CardDescription>
            Configure booking and cancellation rules
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="cancellationDays">
              Cancellation Notice (Days)
            </Label>
            <Input
              id="cancellationDays"
              type="number"
              value={settings.cancellationDays}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  cancellationDays: parseInt(e.target.value),
                })
              }
            />
            <p className="text-sm text-slate-500">
              Customers must cancel at least this many days
              before appointment
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="downPayment">
              Down Payment (%)
            </Label>
            <Input
              id="downPayment"
              type="number"
              value={settings.downPaymentPercentage}
              onChange={(e) =>
                setSettings({
                  ...settings,
                  downPaymentPercentage: parseInt(
                    e.target.value,
                  ),
                })
              }
            />
          </div>

        </CardContent>
      </Card>

      {/* Database Management & Backups */}
      <Card>
        <CardHeader>
          <div className="flex items-center gap-2">
            <Server className="w-5 h-5" />
            <div>
              <CardTitle>Database & Backups</CardTitle>
              <CardDescription>
                Browser backup availability and restore information
              </CardDescription>
            </div>
          </div>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="flex flex-col sm:flex-row items-center gap-4 py-2">
            <div className="flex-1 space-y-1">
              <Label>Export Backup (unavailable)</Label>
              <p id="backup-export-unavailable" className="text-sm text-slate-500">
                Browser backup export is unavailable until a secure, authorized backup process is verified. No database data is exported here.
              </p>
            </div>
            <Button type="button" variant="outline" disabled aria-describedby="backup-export-unavailable">
              <Download className="w-4 h-4 mr-2" />
              Backup unavailable
            </Button>
          </div>
          <Separator />
          <div className="flex flex-col sm:flex-row items-center gap-4 py-2">
            <div className="flex-1 space-y-1">
              <Label>Restore Backup</Label>
              <p className="text-sm text-slate-500">
                Data restore from ZIP format is intended for direct backend deployment.
              </p>
            </div>
            <div className="relative">
              <Input
                type="file"
                accept=".zip"
                className="hidden"
                id="restore-file"
                onChange={handleRestoreBackup}
              />
              <Label
                htmlFor="restore-file"
                className="cursor-pointer inline-flex items-center justify-center whitespace-nowrap rounded-md text-sm font-medium ring-offset-background transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 disabled:pointer-events-none disabled:opacity-50 border border-input bg-background hover:bg-accent hover:text-accent-foreground h-10 px-4 py-2"
              >
                <Upload className="w-4 h-4 mr-2" />
                Upload Config
              </Label>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Save Button */}
      <div className="flex justify-end">
        <Button onClick={handleSave} size="lg" disabled={isSaving || isLoading}>
          <Save className="w-4 h-4 mr-2" />
          {isSaving ? 'Saving to Database...' : isLoading ? 'Loading...' : 'Save All Settings'}
        </Button>
      </div>



    </div>
  );
}