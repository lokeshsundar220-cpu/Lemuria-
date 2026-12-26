const { Staff, Task, AuditLog } = require('../models');
const taskService = require('./taskService');
const attendanceService = require('./attendanceService');
const { PUBLIC_HOTEL_FIELDS } = require('../config/hotelFields');

class StaffService {
  async startDuty(staffId, userId = null) {
    const { staff } = await attendanceService.startAttendance(staffId, userId);

    console.log(`[StaffService] Staff ${staff.staffCode} (${staff.department}) started duty. Triggering dispatch for pending tasks...`);
    const targetHotelId = staff.hotelId?._id || staff.hotelId || staff.hotel;
    await taskService.dispatchPendingTasksForHotelDepartment(targetHotelId, staff.department);

    return staff;
  }

  async endDuty(staffId, userId = null) {
    const { staff } = await attendanceService.manualEndAttendance(staffId, userId);
    return staff;
  }

  async getStaffList(hotelId, filters = {}) {
    const { getDepartmentVariants } = require('../utils/department');
    const andConditions = [];
    if (hotelId) {
      andConditions.push({
        $or: [{ hotelId }, { hotel: hotelId }, { hotelAccess: hotelId }]
      });
    }
    if (filters.department) {
      andConditions.push({
        department: { $in: getDepartmentVariants(filters.department) }
      });
    }
    if (filters.dutyStatus || filters.duty) {
      const dutyVal = filters.dutyStatus || filters.duty;
      andConditions.push({
        $or: [{ duty: dutyVal }, { dutyStatus: dutyVal }]
      });
    }
    if (filters.availability) {
      andConditions.push({ availability: filters.availability });
    }
    if (filters.accountStatus === 'DISABLED' || filters.enabled === false) {
      andConditions.push({ enabled: false });
    } else if (filters.accountStatus === 'ENABLED' || filters.enabled === true) {
      andConditions.push({ enabled: true });
    }

    const query = andConditions.length > 0 ? { $and: andConditions } : {};
    return await Staff.find(query).populate('hotelId', PUBLIC_HOTEL_FIELDS).populate('currentTaskId').sort({ department: 1, name: 1 });
  }

  async updateAvailability(staffId, availability, taskId = null) {
    const staff = await Staff.findById(staffId);
    if (!staff) throw new Error('Staff not found');

    staff.availability = availability;
    if (taskId) {
      staff.currentTaskId = taskId;
    } else if (availability === 'AVAILABLE') {
      staff.currentTaskId = null;
    }

    await staff.save();
    return staff;
  }
}

module.exports = new StaffService();
